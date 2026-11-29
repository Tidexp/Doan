import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";
import { env, hasGemini } from "@/lib/env";
import { embedQuery } from "./embeddings";
import { extractSearchTerms } from "./query-terms";

export type RetrievedChunk = {
  chunkId: string;
  sourceId: string;
  title: string;
  content: string;
  /** Fused rank score (RRF), only comparable within one search. */
  score: number;
  /** Cosine similarity to the query, when a vector match happened. */
  similarity?: number;
  /** True when the chunk matched the keyword search. */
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

async function lexicalSearch(query: string, allowedSourceIds: string[], limit: number) {
  const tsQuery = extractSearchTerms(query).tsQuery;
  if (!tsQuery) return [];
  const q = sql`to_tsquery('simple', immutable_unaccent(${tsQuery}))`;
  const rank = sql<number>`ts_rank_cd(${documentChunks.searchVector}, ${q})`;
  try {
    const rows = await db
      .select({ ...chunkColumns, rank })
      .from(documentChunks)
      .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
      .where(and(searchableSource(allowedSourceIds), sql`${documentChunks.searchVector} @@ ${q}`))
      .orderBy(desc(rank))
      .limit(limit);
    return rows.map((row) => toRetrieved(row, { lexicalHit: true }));
  } catch (error) {
    // Most likely the search_vector column is missing: run `npm run db:rag-upgrade`.
    console.error("Lexical search failed:", error);
    return [];
  }
}

function fold(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase();
}

/**
 * OR-style keyword search matches on any single word, so a lone common word
 * ("liên quan") must not pull in an unrelated chunk: require a multi-word phrase
 * or at least half of the query's content words.
 */
function strongKeywordMatch(content: string, terms: ReturnType<typeof extractSearchTerms>) {
  const tokens = fold(content).match(/[\p{L}\p{N}]+/gu) ?? [];
  const words = new Set(tokens);
  const folded = ` ${tokens.join(" ")} `;
  const longPhrase = terms.phrases.some(
    (phrase) => phrase.split(" ").length >= 3 && folded.includes(` ${fold(phrase)} `),
  );
  if (longPhrase) return true;
  if (!terms.words.length) return false;
  const covered = terms.words.filter((word) => words.has(fold(word))).length;
  return covered / terms.words.length >= 0.5;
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

/** Drop chunks that are near-copies of a higher-ranked chunk (overlap, duplicate files). */
export function dropNearDuplicates(chunks: RetrievedChunk[], threshold = 0.8) {
  const kept: { chunk: RetrievedChunk; shingles: Set<string> }[] = [];
  for (const chunk of chunks) {
    const shingles = wordShingles(chunk.content);
    if (kept.some((other) => jaccard(other.shingles, shingles) >= threshold)) continue;
    kept.push({ chunk, shingles });
  }
  return kept.map((item) => item.chunk);
}

/**
 * Hybrid retrieval: vector (HNSW) + accent-insensitive keyword search,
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
  const terms = extractSearchTerms(query);
  const relevant = [...fused.values()].filter(
    (chunk) =>
      (chunk.similarity ?? 0) >= minSimilarity ||
      (chunk.lexicalHit && strongKeywordMatch(chunk.content, terms)),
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
