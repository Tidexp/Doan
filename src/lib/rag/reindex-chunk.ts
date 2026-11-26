import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks } from "@/lib/db/schema";
import { deleteGraphByChunkId, upsertGraphBatch } from "@/lib/graph/queries";
import { env, hasGemini, hasNeo4j } from "@/lib/env";
import { embedText } from "@/lib/rag/embeddings";
import { extractGraphFromChunk } from "@/lib/rag/extract";
import { hashContent } from "@/lib/rag/chunk";

export async function reindexChunk(sourceId: string, chunkId: string) {
  if (!hasGemini()) throw new Error("GEMINI_API_KEY is required to reindex chunks");
  const [chunk] = await db
    .select()
    .from(documentChunks)
    .where(
      and(eq(documentChunks.id, chunkId), eq(documentChunks.sourceId, sourceId)),
    )
    .limit(1);
  if (!chunk) throw new Error(`Chunk ${chunkId} not found`);

  const [embedding, extraction] = await Promise.all([
    embedText(chunk.content),
    hasNeo4j() && env().ENABLE_GRAPH_EXTRACTION ? extractGraphFromChunk(chunk.content) : Promise.resolve(null),
  ]);

  if (hasNeo4j() && extraction) {
    await deleteGraphByChunkId(sourceId, chunkId);
    await upsertGraphBatch([{ sourceId, chunkId, ...extraction }]);
  }

  const metadata = {
    ...chunk.metadata,
    contentHash: hashContent(chunk.content),
    indexingStatus: undefined,
  };
  await db
    .update(documentChunks)
    .set({ embedding, metadata })
    .where(
      and(
        eq(documentChunks.id, chunkId),
        eq(documentChunks.sourceId, sourceId),
        eq(documentChunks.content, chunk.content),
      ),
    );
}

export async function markChunkIndexingFailed(
  sourceId: string,
  chunkId: string,
) {
  const [chunk] = await db
    .select({ metadata: documentChunks.metadata })
    .from(documentChunks)
    .where(
      and(eq(documentChunks.id, chunkId), eq(documentChunks.sourceId, sourceId)),
    )
    .limit(1);
  if (!chunk) return;

  await db
    .update(documentChunks)
    .set({
      metadata: { ...chunk.metadata, indexingStatus: "failed" },
    })
    .where(
      and(eq(documentChunks.id, chunkId), eq(documentChunks.sourceId, sourceId)),
    );
}
