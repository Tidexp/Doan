import { db } from "@/lib/db";
import { documentChunks } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { currentEmbeddingModel } from "@/lib/rag/embeddings";
import { hasStaleVector } from "@/lib/rag/reembed";

/** Documents with vectors that new ones cannot be compared with: another model, or made without the title. */
export async function listStaleSourceIds(): Promise<string[]> {
  const rows = await db.selectDistinct({ id: documentChunks.sourceId }).from(documentChunks).where(hasStaleVector());
  return rows.map((row) => row.id);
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
