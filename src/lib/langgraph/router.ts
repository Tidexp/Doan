import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { env, hasGemini, hasNeo4j } from "@/lib/env";
import type { RetrievalTrace } from "@/lib/db/schema";
import { traverseRelatedChunks } from "@/lib/graph/queries";
import {
  generateAnswer,
  type Citation,
  type HistoryTurn,
} from "@/lib/rag/generate";
import { extractSearchTerms } from "@/lib/rag/query-terms";
import { rerankChunks } from "@/lib/rag/rerank";
import {
  dropNearDuplicates,
  getChunksByIds,
  hybridSearch,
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

/** Weight of the graph ranking in fusion; the graph route trusts it more. */
const GRAPH_WEIGHT: Record<RagRoute, number> = { vector: 0, hybrid: 1, graph: 2, global: 1 };

const RRF_K = 60;
const CANDIDATES = 24;

const RagState = Annotation.Root({
  question: Annotation<string>(),
  history: Annotation<HistoryTurn[]>(),
  allowedSourceIds: Annotation<string[]>(),
  searchQuery: Annotation<string>(),
  route: Annotation<RagRoute>(),
  mode: Annotation<RetrievalMode>(),
  candidates: Annotation<RetrievedChunk[]>(),
  chunks: Annotation<(RetrievedChunk & { rerankScore?: number })[]>(),
  /** Knowledge-graph context for the prompt (global points or local entities/relations). */
  graphContext: Annotation<string>(),
});

// Relational / multi-document questions: the knowledge graph links entities across documents.
const RELATIONAL =
  /liên quan|quan hệ|so sánh|khác (nhau|gì)|giống (nhau|gì)|mâu thuẫn|trùng lặp|phụ thuộc|ảnh hưởng|chịu trách nhiệm|phụ trách|thuộc (về|phòng)|giữa .+ (và|với) |những (ai|bộ phận|phòng ban|hệ thống|quy trình) nào|liệt kê|tổng hợp|các bên/;
// Corpus-wide / sensemaking questions: answered from community reports (global search).
const GLOBAL =
  /tổng quan|khái quát|bức tranh (chung|tổng thể)|nhìn chung|điểm chung|xu hướng|chủ đề chính|(những|các) (chủ đề|vấn đề|nội dung|lĩnh vực) (chính|nào|quan trọng)|toàn bộ (tài liệu|quy định|chính sách|công ty|hệ thống)|tất cả (các )?(tài liệu|quy định|chính sách)|tổng hợp (các|những|toàn bộ|tất cả)|so sánh (giữa )?(các|những) (đơn vị|chi nhánh|công ty|phòng ban|tài liệu|quy định|chính sách)|giữa các (đơn vị|chi nhánh|công ty|phòng ban)|khác nhau (thế nào|ra sao) giữa các/;
// Single-fact lookups: one passage usually holds the answer.
const FACTUAL =
  /là gì|là ai|định nghĩa|bao nhiêu|mấy|khi nào|ngày nào|thời hạn|ở đâu|mức (phạt|lương|phí)|có được .+ không|tóm tắt|(^|\s)gì(\s|\?|$)|(mức|loại|cấp|bước) nào|tên là|ai (là|làm)/;

/** Rule-based routing on question shape (cheap, deterministic, explainable). */
export function classifyRoute(question: string, globalAvailable = false): RagRoute {
  if (!hasNeo4j()) return "vector";
  const q = question.normalize("NFC").toLowerCase();
  if (globalAvailable && GLOBAL.test(q)) return "global";
  const relational = RELATIONAL.test(q);
  const factual = FACTUAL.test(q);
  if (relational && !factual) return "graph";
  if (factual && !relational) return "vector";
  return "hybrid";
}

async function rewriteNode(state: typeof RagState.State) {
  const searchQuery =
    hasGemini() && state.mode !== "vector-only"
      ? await rewriteFollowUp(state.question, state.history)
      : state.question;
  const route: RagRoute =
    state.mode === "auto"
      ? classifyRoute(searchQuery, await hasCommunities())
      : state.mode === "vector-only"
        ? "vector"
        : state.mode;
  return { searchQuery, route };
}

const GRAPH_COOLDOWN_MS = 5 * 60_000;
let graphDownUntil = 0;

async function retrieveNode(state: typeof RagState.State) {
  const graphWeight = GRAPH_WEIGHT[state.route];
  const runGraph = graphWeight > 0 && hasNeo4j() && Date.now() >= graphDownUntil;

  const [searchHits, graphHits] = await Promise.all([
    hybridSearch(state.searchQuery, state.allowedSourceIds, CANDIDATES, {
      lexical: state.mode !== "vector-only",
    }),
    runGraph
      ? (async () => {
          const { phrases, words } = extractSearchTerms(state.searchQuery);
          // Multi-word phrases first: Vietnamese compounds match entity labels better.
          const terms = [...phrases, ...words.filter((w) => w.length > 2)].slice(0, 12);
          const hits = await traverseRelatedChunks(terms, state.allowedSourceIds, 12, state.searchQuery).catch(
            (error: unknown) => {
              graphDownUntil = Date.now() + GRAPH_COOLDOWN_MS;
              const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
              console.warn(`Graph traversal skipped for 5 min: ${reason}`);
              return [];
            },
          );
          const ordered = [...hits].sort((a, b) => a.hops - b.hops);
          const chunks = await getChunksByIds([...new Set(ordered.map((h) => h.chunkId))]);
          const position = new Map(ordered.map((hit, index) => [hit.chunkId, index]));
          return chunks.sort(
            (a, b) => (position.get(a.chunkId) ?? 0) - (position.get(b.chunkId) ?? 0),
          );
        })()
      : Promise.resolve([] as RetrievedChunk[]),
  ]);

  // Graph results join the fusion as a third ranked list.
  const fused = new Map(searchHits.map((chunk) => [chunk.chunkId, { ...chunk }]));
  graphHits.forEach((chunk, rank) => {
    const bonus = graphWeight / (RRF_K + rank + 1);
    const existing = fused.get(chunk.chunkId);
    if (existing) existing.score += bonus;
    else fused.set(chunk.chunkId, { ...chunk, score: bonus });
  });

  const candidates = dropNearDuplicates(
    [...fused.values()].sort((a, b) => b.score - a.score),
  ).slice(0, CANDIDATES);
  return { candidates };
}

async function rerankNode(state: typeof RagState.State) {
  const { RAG_TOP_K, RAG_RERANK } = env();
  const chunks =
    RAG_RERANK && hasGemini() && state.mode !== "vector-only" && state.candidates.length > RAG_TOP_K
      ? await rerankChunks(state.searchQuery, state.candidates, RAG_TOP_K)
      : state.candidates.slice(0, RAG_TOP_K);
  return { chunks };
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
  .addEdge("retrieve", "rerank")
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

/** Rewrite → (global | retrieve → rerank → conflicts → graph context). Generation is separate so it can be streamed. */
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
    searchQuery: input.question,
    route: "vector",
    mode: input.mode ?? "auto",
    candidates: [],
    chunks: [],
    graphContext: "",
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
