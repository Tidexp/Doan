import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, processingLogs, type ChunkMetadata } from "@/lib/db/schema";
import { setSourceStatus, timedStep } from "@/lib/db/logger";
import { env, hasGemini, hasNeo4j } from "@/lib/env";
import { ensureGraphIndexes, getNeo4j } from "@/lib/graph/client";
import {
  deleteGraphBySourceId,
  upsertGraphBatch,
  type GraphPayload,
} from "@/lib/graph/queries";
import { detectConflicts, type InChunkConflict } from "@/lib/graph/cross-document-conflicts";
import { chunkDocument, hashContent, type TextChunk } from "./chunk";
import { flagNearDuplicates } from "./dedup";
import { currentEmbeddingModel, embedMany } from "./embeddings";
import { extractMany } from "./extract";
import { parseDocument } from "./parse";

const INSERT_BATCH = 100;
// Each 3072-dim vector is ~40 KB of SQL text; keep UPDATE statements modest.
const EMBED_UPDATE_BATCH = 40;

type PreparedChunk = TextChunk & {
  manuallyEdited?: boolean;
  originalHash?: string;
  embedding?: number[];
};

function toVectorLiteral(values: number[]) {
  return `[${values.join(",")}]`;
}

/** Write many embeddings with one UPDATE … FROM (VALUES …) per batch. */
export async function updateEmbeddings(rows: { id: string; embedding: number[] }[]) {
  for (let i = 0; i < rows.length; i += EMBED_UPDATE_BATCH) {
    const slice = rows.slice(i, i + EMBED_UPDATE_BATCH);
    const values = sql.join(
      slice.map((row) => sql`(${row.id}::uuid, ${toVectorLiteral(row.embedding)}::vector)`),
      sql`, `,
    );
    await db.execute(sql`
      UPDATE document_chunks AS d
      SET embedding = v.embedding
      FROM (VALUES ${values}) AS v(id, embedding)
      WHERE d.id = v.id`);
  }
}

function wordSet(text: string) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/**
 * Whether an edit that no longer matches by hash still covers roughly the same
 * text as the new chunk; chunk boundaries move when the chunker changes.
 */
function sameRegion(edited: string, fresh: string) {
  const ratio = edited.length / Math.max(1, fresh.length);
  if (ratio < 0.6 || ratio > 1.6) return false;
  const a = wordSet(edited);
  const b = wordSet(fresh);
  let shared = 0;
  for (const word of b) if (a.has(word)) shared++;
  return shared / Math.max(1, b.size) >= 0.7;
}

/**
 * Re-apply manual edits and reuse previous embeddings.
 * - Edits are matched by the hash of the chunk they replaced, so a changed
 *   document never attaches an edit to the wrong chunk.
 * - Embeddings are reused when content is byte-identical and the embedding
 *   model is unchanged, which makes retries nearly free while a provider
 *   switch re-embeds everything.
 */
async function reconcileWithPrevious(sourceId: string, chunks: TextChunk[]) {
  const previous = await db
    .select({
      content: documentChunks.content,
      metadata: documentChunks.metadata,
      embedding: documentChunks.embedding,
    })
    .from(documentChunks)
    .where(eq(documentChunks.sourceId, sourceId));

  const embeddingByHash = new Map<string, number[]>();
  const edits: (typeof previous)[number][] = [];

  const model = currentEmbeddingModel();
  // Rows from before model tracking were embedded with Gemini.
  const sameSpace = (meta: ChunkMetadata) =>
    (meta.embeddingModel ?? `gemini:${env().GEMINI_EMBEDDING_MODEL}`) === model;
  for (const row of previous) {
    if (row.embedding && sameSpace(row.metadata)) {
      embeddingByHash.set(row.metadata.contentHash ?? hashContent(row.content), row.embedding);
    }
    if (row.metadata.manuallyEdited) edits.push(row);
  }

  // 1) Exact: the edit replaced a generated chunk whose text is unchanged.
  // 2) Fuzzy: chunk boundaries moved (chunker change, source tweak) but the edit
  //    still covers roughly the same text; prefer the same position.
  const editFor = new Map<number, (typeof previous)[number]>();
  const unmatched: typeof edits = [];
  for (const edit of edits) {
    const target = edit.metadata.originalHash
      ? chunks.find((c) => c.contentHash === edit.metadata.originalHash && !editFor.has(c.chunkIndex))
      : undefined;
    if (target) editFor.set(target.chunkIndex, edit);
    else unmatched.push(edit);
  }
  let lost = 0;
  for (const edit of unmatched) {
    const candidates = chunks.filter(
      (c) => !editFor.has(c.chunkIndex) && sameRegion(edit.content, c.content),
    );
    const target =
      candidates.find((c) => c.chunkIndex === edit.metadata.chunkIndex) ?? candidates[0];
    if (target) editFor.set(target.chunkIndex, edit);
    else lost++;
  }
  if (lost) {
    console.warn(
      `[${sourceId}] ${lost} manual edit(s) no longer match any chunk after re-chunking and were not restored.`,
    );
  }

  const prepared: PreparedChunk[] = chunks.map((chunk) => {
    const edit = editFor.get(chunk.chunkIndex);
    const base: PreparedChunk = edit
      ? {
          ...chunk,
          content: edit.content,
          heading: edit.metadata.heading,
          tokenCount: edit.metadata.tokenCount,
          contentHash: hashContent(edit.content),
          originalHash: chunk.contentHash,
          manuallyEdited: true,
        }
      : chunk;
    return { ...base, embedding: embeddingByHash.get(base.contentHash) };
  });
  const restoredEdits = editFor.size;

  return { prepared, restoredEdits, reused: prepared.filter((c) => c.embedding).length };
}

function metadataFor(chunk: PreparedChunk): ChunkMetadata {
  return {
    chunkIndex: chunk.chunkIndex,
    heading: chunk.heading,
    ...(chunk.headingPath ? { headingPath: chunk.headingPath } : {}),
    ...(chunk.pageStart ? { pageStart: chunk.pageStart, pageEnd: chunk.pageEnd } : {}),
    tokenCount: chunk.tokenCount,
    contentHash: chunk.contentHash,
    embeddingModel: currentEmbeddingModel(),
    ...(chunk.manuallyEdited
      ? { manuallyEdited: true, originalHash: chunk.originalHash }
      : {}),
    ...(!chunk.embedding && !hasGemini() ? { indexingStatus: "unavailable" as const } : {}),
  };
}

export async function processSource(sourceId: string) {
  const source = await db.query.sources.findFirst({
    where: (s, { eq: equals }) => equals(s.id, sourceId),
  });
  if (!source) throw new Error(`Source ${sourceId} not found`);

  await setSourceStatus(sourceId, "processing", { errorMessage: null });

  try {
    const parsed = await timedStep(sourceId, "parse", () =>
      parseDocument(source.fileUrl, source.mimeType),
    );

    const { prepared, restoredEdits, reused } = await timedStep(sourceId, "chunk", async () => {
      const chunks = chunkDocument(parsed.text, { pages: parsed.pages });
      if (chunks.length === 0) {
        throw new Error("Không trích xuất được nội dung văn bản nào từ tài liệu.");
      }
      return reconcileWithPrevious(sourceId, chunks);
    });

    const stored = await timedStep(
      sourceId,
      "insert_chunks",
      () =>
        db.transaction(async (tx) => {
          await tx.delete(documentChunks).where(eq(documentChunks.sourceId, sourceId));
          const ids: { id: string; content: string; hasEmbedding: boolean }[] = [];
          for (let i = 0; i < prepared.length; i += INSERT_BATCH) {
            const slice = prepared.slice(i, i + INSERT_BATCH);
            const rows = await tx
              .insert(documentChunks)
              .values(
                slice.map((chunk) => ({
                  sourceId,
                  content: chunk.content,
                  embedding: chunk.embedding ?? null,
                  metadata: metadataFor(chunk),
                })),
              )
              .returning({ id: documentChunks.id, content: documentChunks.content });
            rows.forEach((row, index) =>
              ids.push({ ...row, hasEmbedding: Boolean(slice[index].embedding) }),
            );
          }
          return ids;
        }),
      { chunks: prepared.length, restoredEdits, reusedEmbeddings: reused },
    );

    await setSourceStatus(sourceId, "processing", {
      pageCount: parsed.pageCount ?? null,
      chunkCount: stored.length,
    });

    const config = env();
    const wantGraph = hasNeo4j() && hasGemini() && config.ENABLE_GRAPH_EXTRACTION;

    // Graph extraction only needs the chunk text, so its LLM calls start now and
    // run while the embeddings are computed (the two used to run one after the other).
    let failedChunks = 0;
    const extractStats = { chunks: stored.length, requests: 0, failed: 0 };
    const extraction = wantGraph
      ? timedStep(
          sourceId,
          "extract_graph",
          async () => {
            const { results, requests } = await extractMany(stored.map((chunk) => chunk.content));
            failedChunks = results.filter((r) => r === null).length;
            Object.assign(extractStats, { requests, failed: failedChunks });
            if (failedChunks) {
              console.warn(`[${sourceId}] Graph extraction failed for ${failedChunks}/${stored.length} chunks`);
            }
            return results
              .map((r, index) => (r ? { chunkId: stored[index].id, ...r } : null))
              .filter(
                (p): p is NonNullable<typeof p> =>
                  Boolean(
                    p && (p.entities.length || p.relations.length || p.conflicts.length || p.facts.length),
                  ),
              );
          },
          extractStats,
        )
      : null;
    // Handled below; this only keeps an early failure from being reported as unhandled.
    extraction?.catch(() => undefined);

    const missing = stored.filter((chunk) => !chunk.hasEmbedding);
    if (hasGemini() && missing.length) {
      await timedStep(
        sourceId,
        "embed",
        async () => {
          const vectors = await embedMany(missing.map((chunk) => chunk.content));
          await updateEmbeddings(
            missing.map((chunk, index) => ({ id: chunk.id, embedding: vectors[index] })),
          );
        },
        { chunks: missing.length },
      );
    }

    // Searchable from here on (retrieval accepts vector_ready documents).
    await setSourceStatus(sourceId, "vector_ready");

    // Near-duplicate search needs only the embeddings: run it alongside the graph steps.
    const dedup = hasGemini()
      ? timedStep(sourceId, "dedup", () => flagNearDuplicates(sourceId))
      : Promise.resolve(0);
    dedup.catch(() => undefined);

    if (hasNeo4j()) {
      // The graph only enriches retrieval: if Neo4j is unreachable the document
      // is still searchable, so never fail the whole source over it.
      try {
        await getNeo4j()!.verifyConnectivity();
        let inChunkConflicts: InChunkConflict[] = [];
        if (extraction) {
          const payloads = await extraction;
          if (failedChunks) {
            await db.insert(processingLogs).values({
              sourceId,
              step: "extract_graph_incomplete",
              durationMs: 0,
              ok: false,
              detail: { failedChunks, chunks: stored.length },
            });
          }

          await timedStep(sourceId, "graph_write", async () => {
            await ensureGraphIndexes();
            // Chunk ids changed: drop the previous graph for this document first.
            await deleteGraphBySourceId(sourceId);
            await upsertGraphBatch(
              payloads.map<GraphPayload>((payload) => ({ sourceId, ...payload })),
            );
          });
          inChunkConflicts = payloads.flatMap((p) =>
            p.conflicts.map((c) => ({ chunkId: p.chunkId, ...c })),
          );
        }
        await setSourceStatus(sourceId, "graph_ready");

        if (process.env.ENABLE_CROSS_DOCUMENT_CONFLICTS !== "false") {
          await timedStep(sourceId, "detect_conflicts", () =>
            detectConflicts(sourceId, inChunkConflicts),
          );
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
        console.warn(`[${sourceId}] Graph step skipped: ${reason}`);
      }
    }

    await dedup;
    await setSourceStatus(sourceId, "completed");
  } catch (error) {
    await setSourceStatus(sourceId, "failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
