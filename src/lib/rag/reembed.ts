/**
 * Replace the vectors that were made another way than new ones (another model, or
 * without the title), and nothing else. Reprocessing the documents does it too,
 * but also extracts the whole graph again.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { currentEmbeddingModel, embedMany, passageText } from "./embeddings";

const BATCH = 50;

/** SQL condition; chunks from before models were recorded were embedded with Gemini. */
export function hasStaleVector() {
  return sql`${documentChunks.embedding} IS NOT NULL
    AND coalesce(${documentChunks.metadata}->>'embeddingModel', ${`gemini:${env().GEMINI_EMBEDDING_MODEL}`}) <> ${currentEmbeddingModel()}`;
}

export async function staleChunks() {
  const rows = await db
    .select({ id: documentChunks.id, sourceId: documentChunks.sourceId, title: sources.title, content: documentChunks.content })
    .from(documentChunks)
    .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
    .where(hasStaleVector());
  return rows.map(({ title, ...chunk }) => ({ ...chunk, embedded: passageText(title, chunk.content) }));
}

type SavedVectors = { get(text: string): number[] | undefined; add(text: string, vector: number[]): void };

/** Written batch by batch, so a run that is cut short goes on where it stopped. */
export async function renewVectors(
  chunks: Awaited<ReturnType<typeof staleChunks>>,
  saved: SavedVectors,
  onBatch: (written: number) => void = () => undefined,
) {
  let written = 0;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    const missing = batch.filter((chunk) => !saved.get(chunk.embedded));
    const vectors = await embedMany(missing.map((chunk) => chunk.embedded));
    missing.forEach((chunk, n) => saved.add(chunk.embedded, vectors[n]));

    const values = sql.join(
      batch.map((chunk) => sql`(${chunk.id}::uuid, ${chunk.content}::text, ${`[${saved.get(chunk.embedded)!.join(",")}]`}::vector)`),
      sql`, `,
    );
    // Edited in the meantime: the vector belongs to the old text, the edit has its own job.
    const rows = await db.execute(sql`
      UPDATE document_chunks AS d
      SET embedding = v.embedding, metadata = d.metadata || jsonb_build_object('embeddingModel', ${currentEmbeddingModel()}::text)
      FROM (VALUES ${values}) AS v(id, content, embedding)
      WHERE d.id = v.id AND d.content = v.content AND d.embedding IS NOT NULL
      RETURNING d.id`);
    onBatch((written += rows.length));
  }
  // The replaced vectors stay in the HNSW index until then, and crowd its candidate list.
  if (written) await db.execute(sql`VACUUM (ANALYZE) document_chunks`);
  return written;
}
