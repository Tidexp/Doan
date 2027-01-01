import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { env, hasGemini, hasNeo4j, isLocalLLM } from "@/lib/env";
import type { RetrievalTrace } from "@/lib/db/schema";
import { graphReachable } from "@/lib/graph/client";
import { chunksNaming, organisationsIn, traverseRelatedChunks } from "@/lib/graph/queries";
import {
  generateAnswer,
  type Citation,
  type HistoryTurn,
} from "@/lib/rag/generate";
import { extractSearchTerms } from "@/lib/rag/query-terms";
import { asksForSeveral, asksInSteps, asksThroughAnother, fits, forPlacesAsked, spacedWords, spellOut } from "@/lib/rag/question";
import { MAX_PASSAGES, rerankChunks } from "@/lib/rag/rerank";
import {
  documentTitles,
  dropNearDuplicates,
  getChunksByIds,
  hybridSearch,
  namedDocuments,
  orderByWords,
  type RetrievedChunk,
} from "@/lib/rag/retrieve";
import { rewriteFollowUp } from "@/lib/rag/rewrite";
import { listConflictsForChunks } from "@/lib/quality";
import { globalSearch, hasCommunities, localGraphContext } from "@/lib/graph/global-search";

/** "global" = GraphRAG map-reduce over community reports (corpus-wide questions). */
export type RagRoute = "vector" | "graph" | "hybrid" | "global";
/**
 * "auto" picks a route per question. The others force a configuration for
 * evaluation; "vector-only" is the baseline: embedding search alone, no
 * keyword search, graph, query rewrite or rerank.
 */
export type RetrievalMode = "auto" | "vector-only" | RagRoute;

const CANDIDATES = 24;
/** Candidates that only the graph walk found; the rerank step decides whether they move up. */
const GRAPH_CANDIDATES = 4;
/** For a comparison or a list: so many from the search, then others that name what was asked. */
const SEVERAL_CANDIDATES = 40;
const NAMED_CANDIDATES = 16;
/** From the search for a question in steps: all of them are read, ungraded. */
const STEP_CANDIDATES = 20;
/** Passages read for the unit that a question describes. */
const FIRST_STEP = 2;

const RagState = Annotation.Root({
  question: Annotation<string>(),
  history: Annotation<HistoryTurn[]>(),
  allowedSourceIds: Annotation<string[]>(),
  /** Those of them that can be searched (only in "auto"). */
  documents: Annotation<{ id: string; title: string }[]>(),
  searchQuery: Annotation<string>(),
  route: Annotation<RagRoute>(),
  mode: Annotation<RetrievalMode>(),
  candidates: Annotation<RetrievedChunk[]>(),
  chunks: Annotation<(RetrievedChunk & { rerankScore?: number })[]>(),
  /** Knowledge-graph context for the prompt (global points or local entities/relations). */
  graphContext: Annotation<string>(),
  /** The answer has to be put together from many passages (comparison, list). */
  several: Annotation<boolean>(),
});

// Relational / multi-document questions: the knowledge graph links entities across documents.
const RELATIONAL =
  /liên quan|quan hệ|so sánh|khác (nhau|gì)|giống (nhau|gì)|mâu thuẫn|trùng lặp|phụ thuộc|ảnh hưởng|chịu trách nhiệm|phụ trách|thuộc (về|phòng)|giữa .+ (và|với) |những (ai|bộ phận|phòng ban|hệ thống|quy trình) nào|liệt kê|tổng hợp|các bên/;
// Corpus-wide / sensemaking questions: answered from community reports (global search).
// Not "so sánh … giữa các chi nhánh": the reports leave out figures that the documents have.
const GLOBAL =
  /tổng quan|khái quát|bức tranh (chung|tổng thể)|nhìn chung|điểm chung|xu hướng|chủ đề chính|(những|các) (chủ đề|vấn đề|nội dung|lĩnh vực) (chính|nào|quan trọng)|toàn bộ (tài liệu|quy định|chính sách|công ty|hệ thống)|tất cả (các )?(tài liệu|quy định|chính sách)/;
// Single-fact lookups: one passage usually holds the answer.
const FACTUAL =
  /là gì|là ai|định nghĩa|bao nhiêu|mấy|khi nào|ngày nào|thời hạn|ở đâu|mức (phạt|lương|phí)|có được .+ không|tóm tắt|(^|\s)gì(\s|\?|$)|(mức|loại|cấp|bước) nào|tên là|ai (là|làm)/;

/** Rule-based routing on question shape (cheap, deterministic, explainable). */
export function classifyRoute(question: string, globalAvailable = false): RagRoute {
  if (!hasNeo4j()) return "vector";
  if (globalAvailable && fits(question, GLOBAL)) return "global";
  const relational = fits(question, RELATIONAL);
  const factual = fits(question, FACTUAL);
  if (relational && !factual) return "graph";
  if (factual && !relational) return "vector";
  return "hybrid";
}

async function rewriteNode(state: typeof RagState.State) {
  const [standalone, documents] = await Promise.all([
    hasGemini() && state.mode !== "vector-only" ? rewriteFollowUp(state.question, state.history) : state.question,
    state.mode === "auto" ? documentTitles(state.allowedSourceIds) : [],
  ]);
  const searchQuery = spellOut(standalone, documents.map(({ title }) => title));
  const route: RagRoute =
    state.mode === "auto"
      ? classifyRoute(searchQuery, await hasCommunities())
      : state.mode === "vector-only"
        ? "vector"
        : state.mode;
  return { searchQuery, documents, route, several: state.mode === "auto" && asksForSeveral(searchQuery) };
}

/** Passages that mention what the question mentions, found by walking the knowledge graph. */
async function graphPassages(question: string, allowedSourceIds: string[]) {
  const { phrases, words } = extractSearchTerms(question);
  // Multi-word phrases first: Vietnamese compounds match entity labels better.
  const terms = [...phrases, ...words.filter((w) => w.length > 2)].slice(0, 12);
  const hits = await traverseRelatedChunks(terms, allowedSourceIds, 12, question).catch((error: unknown) => {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    console.warn(`Graph traversal skipped: ${reason}`);
    return [];
  });
  const ordered = [...hits].sort((a, b) => a.hops - b.hops);
  const chunks = await getChunksByIds([...new Set(ordered.map((h) => h.chunkId))]);
  const position = new Map(ordered.map((hit, index) => [hit.chunkId, index]));
  return chunks.sort((a, b) => (position.get(a.chunkId) ?? 0) - (position.get(b.chunkId) ?? 0));
}

/**
 * Characters of passages for one answer. All documents of two branches are
 * 92,000 (about 30,000 tokens); a local model reads far less than Gemini.
 */
const maxContextChars = () => (isLocalLLM() ? 12_000 : 200_000);

/** The first passages, as many as fit into the prompt. */
function fitting<T extends { content: string }>(chunks: T[]) {
  let left = maxContextChars();
  return chunks.filter((chunk) => (left -= chunk.content.length) >= 0);
}

/**
 * Candidates for a comparison or a list. The search finds what sounds like the
 * question; the graph knows every passage that mentions "phòng kiểm soát nội bộ",
 * also where the rest of the sentence is about something else. For 39 lists,
 * 91% of the needed passages were found by the search alone and all with both.
 */
async function candidatesForSeveral({ searchQuery: question, documents }: typeof RagState.State) {
  const throughAnother = asksThroughAnother(question);
  const allowedSourceIds = (throughAnother ? forPlacesAsked(question, documents) : documents).map(({ id }) => id);
  const fromGraph = async (lookUp: () => ReturnType<typeof chunksNaming>) => {
    if (!graphReachable()) return [];
    return lookUp().catch((error: unknown) => {
      console.warn("Names not looked up in the graph:", error instanceof Error ? error.message.split("\n")[0] : error);
      return [];
    });
  };
  const [found, names] = await Promise.all([
    hybridSearch(question, allowedSourceIds, asksInSteps(question) ? STEP_CANDIDATES : SEVERAL_CANDIDATES),
    fromGraph(() => chunksNaming(question, allowedSourceIds)),
  ]);
  // A name in a title is found by the search, which weighs titles.
  const titles = documents.map(({ title }) => spacedWords(title));
  const things = names.filter(({ name }) => !titles.some((title) => title.includes(name)));
  if (throughAnother) {
    // The first passages say which unit it is, the graph where else that unit is mentioned.
    const firstStep = found.slice(0, FIRST_STEP).map((chunk) => chunk.chunkId);
    things.push(...(await fromGraph(() => organisationsIn(firstStep, allowedSourceIds))));
  }
  const named = new Set(things.flatMap(({ chunkIds }) => chunkIds));
  const missed = [...named].filter((id) => !found.some((chunk) => chunk.chunkId === id));
  // "phòng kế toán" at the branch that was asked about before the one of another branch.
  const asked = [question, ...things.map(({ name }) => name)].join(" ");
  const all = [...found, ...(await getChunksByIds((await orderByWords(asked, missed, allowedSourceIds)).slice(0, NAMED_CANDIDATES)))];
  return dropNearDuplicates([...all.filter((chunk) => named.has(chunk.chunkId)), ...all.filter((chunk) => !named.has(chunk.chunkId))]);
}

async function retrieveNode(state: typeof RagState.State) {
  if (state.mode === "auto") {
    // "So sánh quy chế công tác phí của ba chi nhánh", "Hà Nội quy định gì về mua sắm?": documents
    // to read whole. A search for the best passages leaves clauses out, and more of them the more there are.
    const documents = await namedDocuments(state.searchQuery, state.documents);
    if (documents.length && fitting(documents).length === documents.length) return { chunks: documents };
    if (state.several) return { candidates: await candidatesForSeveral(state) };
  }

  // Not in "auto": for 114 questions the walk found no right passage that the
  // search had missed, and ranked with the others it pushed right ones out. The
  // forced routes still walk, so that an evaluation can measure it again.
  const walkGraph = state.mode !== "auto" && state.route !== "vector" && graphReachable();

  const [searchHits, graphHits] = await Promise.all([
    hybridSearch(state.searchQuery, state.allowedSourceIds, CANDIDATES, {
      lexical: state.mode !== "vector-only",
    }),
    walkGraph ? graphPassages(state.searchQuery, state.allowedSourceIds) : [],
  ]);

  const found = new Set(searchHits.map((chunk) => chunk.chunkId));
  const extra = graphHits.filter((chunk) => !found.has(chunk.chunkId)).slice(0, GRAPH_CANDIDATES);
  return { candidates: dropNearDuplicates([...searchHits.slice(0, CANDIDATES - extra.length), ...extra]) };
}

async function rerankNode(state: typeof RagState.State) {
  const { RAG_TOP_K, RAG_RERANK } = env();
  // Graded one by one, the passage that only tells which unit is meant gets 0. Of 24 such
  // questions 13 kept everything they need after the grading, and 24 without it.
  const inSteps = state.several && asksInSteps(state.searchQuery);
  const chunks =
    RAG_RERANK && hasGemini() && state.mode !== "vector-only" && !inSteps && state.candidates.length > RAG_TOP_K
      ? await rerankChunks(state.searchQuery, state.candidates, RAG_TOP_K, state.several)
      : state.candidates.slice(0, state.several ? MAX_PASSAGES : RAG_TOP_K);
  return { chunks: state.several ? fitting(chunks) : chunks };
}

/** Extra chunks pulled in only because they contradict a selected chunk. */
const MAX_CONFLICT_COUNTERPARTS = 3;

/**
 * Known contradictions (graph-detected): attach a warning to each affected
 * chunk and bring the opposing chunk into context so the answer shows both sides.
 */
async function conflictNode(state: typeof RagState.State) {
  if (state.mode === "vector-only" || state.chunks.length === 0) return {};
  const ids = new Set(state.chunks.map((chunk) => chunk.chunkId));
  const allowed = new Set(state.allowedSourceIds);
  let flags;
  try {
    flags = await listConflictsForChunks([...ids]);
  } catch (error) {
    console.warn("Conflict lookup failed:", error instanceof Error ? error.message : error);
    return {};
  }
  flags = flags.filter((f) => allowed.has(f.leftSourceId) && allowed.has(f.rightSourceId));
  if (flags.length === 0) return {};

  const counterpartIds = [
    ...new Set(
      flags
        .flatMap((f) => [f.leftChunkId, f.rightChunkId])
        .filter((id): id is string => Boolean(id) && !ids.has(id!)),
    ),
  ].slice(0, MAX_CONFLICT_COUNTERPARTS);
  const counterparts = await getChunksByIds(counterpartIds);
  const chunks = [...state.chunks, ...counterparts].map((chunk) => ({ ...chunk }));
  const byId = new Map(chunks.map((chunk) => [chunk.chunkId, chunk]));

  for (const f of flags) {
    const topic = f.subject && f.attribute ? ` về ${f.subject} · ${f.attribute}` : "";
    let note =
      f.leftSourceId === f.rightSourceId
        ? `Mâu thuẫn trong tài liệu${topic}: "${f.leftText}" ⟷ "${f.rightText}"`
        : `Mâu thuẫn${topic}: "${f.leftText}" (${f.leftTitle}) ⟷ "${f.rightText}" (${f.rightTitle})`;
    // A reviewer settled it: say which value holds instead of asking the reader to check.
    const correct = f.review?.correctSourceId;
    if (f.status === "resolved" && correct && f.leftSourceId !== f.rightSourceId) {
      const left = correct === f.leftSourceId;
      note += `. Đã được người quản lý xác nhận: giá trị đúng là "${left ? f.leftText : f.rightText}" (${left ? f.leftTitle : f.rightTitle})${f.review?.note ? ` — ${f.review.note}` : ""}`;
    }
    for (const id of new Set([f.leftChunkId, f.rightChunkId])) {
      const chunk = id ? byId.get(id) : undefined;
      if (chunk && !chunk.conflictNotes?.includes(note)) {
        chunk.conflictNotes = [...(chunk.conflictNotes ?? []), note];
      }
    }
  }
  return { chunks };
}

/** GraphRAG global search; with no usable community report, fall back to local search. */
async function globalNode(state: typeof RagState.State) {
  const result = await globalSearch(state.searchQuery, state.allowedSourceIds).catch((error: unknown) => {
    console.warn("Global search failed:", error instanceof Error ? error.message.split("\n")[0] : error);
    return null;
  });
  if (!result) return { route: "hybrid" as RagRoute };
  return { chunks: result.chunks, graphContext: result.graphContext };
}

/** GraphRAG local context: entities, relations and communities around the chosen chunks. */
async function graphContextNode(state: typeof RagState.State) {
  if (state.mode === "vector-only" || state.route === "vector" || !hasNeo4j()) return {};
  const graphContext = await localGraphContext(
    state.chunks.map((c) => c.chunkId),
    state.allowedSourceIds,
  );
  return { graphContext };
}

const retrievalGraph = new StateGraph(RagState)
  .addNode("rewrite", rewriteNode)
  .addNode("global", globalNode)
  .addNode("retrieve", retrieveNode)
  .addNode("rerank", rerankNode)
  .addNode("conflicts", conflictNode)
  .addNode("enrich", graphContextNode)
  .addEdge(START, "rewrite")
  .addConditionalEdges("rewrite", (s) => (s.route === "global" ? "global" : "retrieve"), ["global", "retrieve"])
  .addConditionalEdges("global", (s) => (s.route === "global" ? END : "retrieve"), [END, "retrieve"])
  .addConditionalEdges("retrieve", (s) => (s.chunks.length ? "conflicts" : "rerank"), ["conflicts", "rerank"])
  .addEdge("rerank", "conflicts")
  .addEdge("conflicts", "enrich")
  .addEdge("enrich", END)
  .compile();

export type RagContext = {
  searchQuery: string;
  route: RagRoute;
  chunks: RetrievedChunk[];
  trace: RetrievalTrace;
  graphContext?: string;
};

/** Rewrite → (global | retrieve → rerank, unless whole documents were read → conflicts → graph context). Generation is separate so it can be streamed. */
export async function retrieveContext(input: {
  question: string;
  history?: HistoryTurn[];
  allowedSourceIds: string[];
  mode?: RetrievalMode;
}): Promise<RagContext> {
  const result = await retrievalGraph.invoke({
    question: input.question,
    history: input.history ?? [],
    allowedSourceIds: input.allowedSourceIds,
    documents: [],
    searchQuery: input.question,
    route: "vector",
    mode: input.mode ?? "auto",
    candidates: [],
    chunks: [],
    graphContext: "",
    several: false,
  });
  return {
    searchQuery: result.searchQuery,
    route: result.route,
    chunks: result.chunks,
    graphContext: result.graphContext || undefined,
    trace: {
      searchQuery: result.searchQuery,
      route: result.route,
      chunks: result.chunks.map((chunk) => ({
        chunkId: chunk.chunkId,
        score: Number(chunk.score.toFixed(5)),
        ...(chunk.rerankScore !== undefined ? { reranked: chunk.rerankScore } : {}),
      })),
    },
  };
}

/** Answer without Gemini: list the best snippets so the app is still usable. */
export function offlineAnswer(chunks: RetrievedChunk[]) {
  const snippets = chunks
    .map((c, i) => `[#${i + 1}] ${c.title}: ${c.content.slice(0, 280)}`)
    .join("\n\n");
  return {
    answer: snippets
      ? `Chưa cấu hình GEMINI_API_KEY. Đây là các đoạn liên quan nhất:\n\n${snippets}`
      : "Không có ngữ cảnh. Hãy nạp tài liệu và cấu hình GEMINI_API_KEY.",
    citations: chunks.map<Citation>((chunk, index) => ({
      referenceNumber: index + 1,
      sourceId: chunk.sourceId,
      chunkId: chunk.chunkId,
      title: chunk.title,
      snippet: chunk.content.slice(0, 240),
    })),
  };
}

export async function runRag(input: {
  question: string;
  history?: HistoryTurn[];
  allowedSourceIds: string[];
}) {
  const context = await retrieveContext(input);
  const { answer, citations } = hasGemini()
    ? await generateAnswer(input.question, context.chunks, input.history, context.graphContext)
    : offlineAnswer(context.chunks);
  return { answer, citations, route: context.route, trace: context.trace };
}
