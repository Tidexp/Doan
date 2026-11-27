import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { currentEmbeddingModel } from "@/lib/rag/embeddings";

/** Documents whose vectors come from a different embedding model than the one now configured. */
export async function listStaleSourceIds(): Promise<string[]> {
  const model = currentEmbeddingModel();
  const legacy = `gemini:${env().GEMINI_EMBEDDING_MODEL}`;
  const rows = await db.execute<{ source_id: string }>(sql`
    SELECT DISTINCT source_id FROM document_chunks
    WHERE embedding IS NOT NULL
      AND coalesce(metadata->>'embeddingModel', ${legacy}) <> ${model}`);
  return rows.map((row) => row.source_id);
}

export async function getAiStatus() {
  const config = env();
  const local = config.LLM_PROVIDER === "local";
  return {
    provider: config.LLM_PROVIDER,
    chatModel: local ? config.LOCAL_CHAT_MODEL : config.GEMINI_ANSWER_MODEL,
    embeddingModel: currentEmbeddingModel(),
    staleDocuments: (await listStaleSourceIds()).length,
  };
}

export type AiStatus = Awaited<ReturnType<typeof getAiStatus>>;
