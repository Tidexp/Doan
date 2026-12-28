import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";
import { detectConflicts } from "@/lib/graph/cross-document-conflicts";
import { replaceChunkGraph } from "@/lib/graph/queries";
import { env, hasGemini, hasNeo4j } from "@/lib/env";
import { currentEmbeddingModel, embedText, passageText } from "@/lib/rag/embeddings";
import { extractGraphFromChunk } from "@/lib/rag/extract";
import { hashContent } from "@/lib/rag/chunk";

export async function reindexChunk(sourceId: string, chunkId: string) {
  if (!hasGemini()) throw new Error("A language model (GEMINI_API_KEY or LLM_PROVIDER=local) is required to reindex chunks");
  const [found] = await db
    .select({ chunk: documentChunks, title: sources.title })
    .from(documentChunks)
    .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
    .where(
      and(eq(documentChunks.id, chunkId), eq(documentChunks.sourceId, sourceId)),
    )
    .limit(1);
  if (!found) throw new Error(`Chunk ${chunkId} not found`);
  const { chunk, title } = found;

  // Edited again in the meantime: the newer edit has its own job, leave the row to it.
  const unchanged = and(
    eq(documentChunks.id, chunkId),
    eq(documentChunks.sourceId, sourceId),
    eq(documentChunks.content, chunk.content),
  );
  const metadata = {
    ...chunk.metadata,
    contentHash: hashContent(chunk.content),
    embeddingModel: currentEmbeddingModel(),
  };

  // The vector is saved before the graph is touched, so the passage can be found
  // again even while Neo4j is away. Editing clears it: a retry finds it done.
  if (!chunk.embedding || chunk.metadata.embeddingModel !== metadata.embeddingModel) {
    const embedding = await embedText(passageText(title, chunk.content));
    const saved = await db
      .update(documentChunks)
      .set({ embedding, metadata })
      .where(unchanged)
      .returning({ id: documentChunks.id });
    if (saved.length === 0) return;
  }

  if (hasNeo4j() && env().ENABLE_GRAPH_EXTRACTION) {
    const extraction = await extractGraphFromChunk(chunk.content);
    await replaceChunkGraph({ sourceId, chunkId, ...extraction });
    if (process.env.ENABLE_CROSS_DOCUMENT_CONFLICTS !== "false") {
      await detectConflicts(sourceId, extraction.conflicts.map((c) => ({ chunkId, ...c })), [chunkId]);
    }
  }

  await db
    .update(documentChunks)
    .set({ metadata: { ...metadata, indexingStatus: undefined } })
    .where(unchanged);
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
