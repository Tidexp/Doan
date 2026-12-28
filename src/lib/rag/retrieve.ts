import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";
import { env, hasGemini } from "@/lib/env";
import { Bm25Index, type KeywordDocument } from "./bm25";
import { embedQuery } from "./embeddings";

export type RetrievedChunk = {
  chunkId: string;
  sourceId: string;
  title: string;
  content: string;
  /** Fused rank score (RRF), only comparable within one search. */
  score: number;
  /** Cosine similarity to the query, when a vector match happened. */
  similarity?: number;
  /** True when the keyword search found enough of the question in the chunk. */
  lexicalHit?: boolean;
  heading?: string;
  headingPath?: string[];
  chunkIndex?: number;
  pageStart?: number;
  pageEnd?: number;
  /** Known contradictions with other chunks, shown to the answer model. */
  conflictNotes?: string[];
};

const RRF_K = 60;
/**
 * Share of the question a keyword hit must contain, rare words counting for more.
 * Every question looks a little like some passage: for 20 questions that the
 * documents do not answer, the best passage reached 0.21.
 */
const MIN_COVERAGE = 0.25;
export const EMBEDDING_DIMS = 3072;

/**
 * A document can be searched once its chunks have embeddings; graph extraction,
 * conflict and duplicate checks finish in the background. Under a tight LLM
 * quota those later steps can take minutes, so waiting for "completed" left
 * fresh uploads invisible for that long.
 */
export const SEARCHABLE_STATUSES = ["vector_ready", "graph_ready", "completed"] as const;

/** Vector searches that failed in this process (e.g. embedding quota exhausted). */
export const retrievalHealth = { vectorFailures: 0, lastError: "" };

const chunkColumns = {
  chunkId: documentChunks.id,
  sourceId: documentChunks.sourceId,
  title: sources.title,
  content: documentChunks.content,
  metadata: documentChunks.metadata,
};

type ChunkRow = {
  chunkId: string;
  sourceId: string;
  title: string;
  content: string;
  metadata: {
    chunkIndex: number;
    heading?: string;
    headingPath?: string[];
    pageStart?: number;
    pageEnd?: number;
  };
};

function toRetrieved(row: ChunkRow, extra: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: row.chunkId,
    sourceId: row.sourceId,
    title: row.title,
    content: row.content,
    heading: row.metadata.heading,
    headingPath: row.metadata.headingPath,
    chunkIndex: row.metadata.chunkIndex,
    pageStart: row.metadata.pageStart,
    pageEnd: row.metadata.pageEnd,
    score: 0,
    ...extra,
  };
}

/** Same expression as the chunks_embedding_halfvec_idx index, so HNSW is used. */
export function halfvecDistance(embedding: number[]) {
  const literal = `[${embedding.join(",")}]`;
  return sql<number>`(${documentChunks.embedding}::halfvec(${sql.raw(String(EMBEDDING_DIMS))})) <=> (${literal}::halfvec(${sql.raw(String(EMBEDDING_DIMS))}))`;
}

const searchableSource = (allowedSourceIds: string[]) =>
  and(inArray(documentChunks.sourceId, allowedSourceIds), inArray(sources.status, [...SEARCHABLE_STATUSES]));

async function vectorSearch(query: string, allowedSourceIds: string[], limit: number) {
  const embedding = await embedQuery(query);
  const distance = halfvecDistance(embedding);
  return db.transaction(async (tx) => {
    // Filtering happens after the HNSW scan; widen the candidate pool so
    // restricting to the user's documents still leaves enough rows.
    await tx.execute(sql`SET LOCAL hnsw.ef_search = 200`);
    const rows = await tx
      .select({ ...chunkColumns, distance })
      .from(documentChunks)
      .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
      .where(and(searchableSource(allowedSourceIds), isNotNull(documentChunks.embedding)))
      .orderBy(asc(distance))
      .limit(limit);
    return rows.map((row) => toRetrieved(row, { similarity: 1 - Number(row.distance) }));
  });
}

/**
 * Changes with every passage or document added, edited or removed, by the web app
 * or the worker: xmin is the transaction that wrote a row.
 */
async function contentVersion() {
  const [row] = await db.execute<{ version: string }>(sql`
    SELECT concat_ws('/',
      (SELECT count(*) || ':' || coalesce(sum(xmin::text::bigint), 0) FROM ${documentChunks}),
      (SELECT count(*) || ':' || coalesce(sum(xmin::text::bigint), 0) FROM ${sources})) AS version`);
  return row.version;
}

/** Searchable documents as they were last read. */
let readSources = new Map<string, { version: string; passages: KeywordDocument[] }>();

/** Reads only the documents that changed since the last time: all of them take seconds over the internet. */
async function loadKeywordIndex() {
  const known = readSources;
  const current = await db
    .select({
      id: sources.id,
      version: sql<string>`concat_ws(':', ${sources}.xmin, count(*), sum(${documentChunks}.xmin::text::bigint))`,
    })
    .from(sources)
    .innerJoin(documentChunks, eq(documentChunks.sourceId, sources.id))
    .where(inArray(sources.status, [...SEARCHABLE_STATUSES]))
    .groupBy(sources.id);
  const next: typeof readSources = new Map(
    current.map(({ id, version }) => {
      const read = known.get(id);
      return [id, read?.version === version ? read : { version, passages: [] }];
    }),
  );
  const changed = current.map(({ id }) => id).filter((id) => next.get(id) !== known.get(id));
  if (changed.length) {
    const rows = await db
      .select({ id: documentChunks.id, sourceId: documentChunks.sourceId, title: sources.title, content: documentChunks.content })
      .from(documentChunks)
      .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
      .where(inArray(documentChunks.sourceId, changed));
    for (const { id, sourceId, title, content } of rows) {
      next.get(sourceId)?.passages.push({ id, sourceId, text: `${title}\n${content}` });
    }
  }
  readSources = next;
  return new Bm25Index([...next.values()].flatMap(({ passages }) => passages));
}

let keywordIndex: { version: string; ready: Promise<Bm25Index> } | undefined;

/** The version is read before the passages, so the index is never older than it says. */
async function currentKeywordIndex() {
  const version = await contentVersion();
  if (keywordIndex?.version !== version) {
    const loading = { version, ready: loadKeywordIndex() };
    keywordIndex = loading;
    loading.ready.catch(() => {
      if (keywordIndex === loading) keywordIndex = undefined;
    });
  }
  return keywordIndex.ready;
}

async function lexicalSearch(query: string, allowedSourceIds: string[], limit: number) {
  try {
    const index = await currentKeywordIndex();
    const hits = index.search(query, new Set(allowedSourceIds), limit).filter((hit) => hit.coverage >= MIN_COVERAGE);
    if (hits.length === 0) return [];
    const rows = await db
      .select(chunkColumns)
      .from(documentChunks)
      .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
      .where(and(searchableSource(allowedSourceIds), inArray(documentChunks.id, hits.map((hit) => hit.id))));
    const byId = new Map(rows.map((row) => [row.chunkId, toRetrieved(row, { lexicalHit: true })]));
    return hits.flatMap((hit) => byId.get(hit.id) ?? []);
  } catch (error) {
    console.error("Keyword search failed:", error);
    return [];
  }
}

function wordShingles(text: string) {
  const words = text.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? [];
  const shingles = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) {
    shingles.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  }
  return shingles;
}

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * Drop chunks that nearly repeat a higher-ranked chunk of the same document
 * (overlap). Not across documents: the clauses of two branches differ by one
 * figure, and dropping one of them loses the branch that was asked about.
 */
export function dropNearDuplicates(chunks: RetrievedChunk[], threshold = 0.8) {
  const kept: { chunk: RetrievedChunk; shingles: Set<string> }[] = [];
  for (const chunk of chunks) {
    const shingles = wordShingles(chunk.content);
    if (kept.some((other) => other.chunk.sourceId === chunk.sourceId && jaccard(other.shingles, shingles) >= threshold)) continue;
    kept.push({ chunk, shingles });
  }
  return kept.map((item) => item.chunk);
}

/**
 * Hybrid retrieval: vector (HNSW) + accent-insensitive BM25 keyword search,
 * fused with Reciprocal Rank Fusion and filtered by a relevance floor.
 */
export async function hybridSearch(
  query: string,
  allowedSourceIds: string[],
  limit = 24,
  options: { lexical?: boolean } = {},
): Promise<RetrievedChunk[]> {
  if (allowedSourceIds.length === 0) return [];
  const pool = Math.max(limit, 30);

  const [vectorHits, lexicalHits] = await Promise.all([
    hasGemini()
      ? vectorSearch(query, allowedSourceIds, pool).catch((error: unknown) => {
          // Keyword (and graph) results still answer; callers such as the
          // evaluation script read this to tell a degraded run from a real one.
          retrievalHealth.vectorFailures += 1;
          retrievalHealth.lastError = (error instanceof Error ? error.message : String(error)).split("\n")[0];
          console.error("Vector search failed:", retrievalHealth.lastError);
          return [] as RetrievedChunk[];
        })
      : Promise.resolve([] as RetrievedChunk[]),
    options.lexical === false
      ? Promise.resolve([] as RetrievedChunk[])
      : lexicalSearch(query, allowedSourceIds, pool),
  ]);

  const fused = new Map<string, RetrievedChunk>();
  const addRanked = (hits: RetrievedChunk[]) => {
    hits.forEach((hit, rank) => {
      const existing = fused.get(hit.chunkId);
      const contribution = 1 / (RRF_K + rank + 1);
      fused.set(hit.chunkId, {
        ...(existing ?? hit),
        similarity: existing?.similarity ?? hit.similarity,
        lexicalHit: existing?.lexicalHit || hit.lexicalHit,
        score: (existing?.score ?? 0) + contribution,
      });
    });
  };
  addRanked(vectorHits);
  addRanked(lexicalHits);

  const minSimilarity = env().RAG_MIN_SIMILARITY;
  const relevant = [...fused.values()].filter(
    (chunk) => chunk.lexicalHit || (chunk.similarity ?? 0) >= minSimilarity,
  );

  return dropNearDuplicates(relevant.sort((a, b) => b.score - a.score)).slice(0, limit);
}

export async function getChunksByIds(ids: string[]): Promise<RetrievedChunk[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select(chunkColumns)
    .from(documentChunks)
    .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
    .where(and(inArray(documentChunks.id, ids), inArray(sources.status, [...SEARCHABLE_STATUSES])));
  return rows.map((row) => toRetrieved(row, { score: 0 }));
}
