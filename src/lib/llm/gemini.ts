import { GoogleGenerativeAI } from "@google/generative-ai";
import { env, isLocalLLM } from "@/lib/env";
import { localChatModel, localEmbeddingModel } from "@/lib/llm/local";

type GeminiModel = ReturnType<GoogleGenerativeAI["getGenerativeModel"]>;

let client: GoogleGenerativeAI | null = null;

export function gemini() {
  const key = env().GEMINI_API_KEY;
  if (!key) {
    throw new Error("GEMINI_API_KEY is not set");
  }
  if (!client) client = new GoogleGenerativeAI(key);
  return client;
}

/** `timeoutMs` bounds each request; use a short one for optional steps (rewrite, rerank). */
export function extractModel(timeoutMs?: number): GeminiModel {
  if (isLocalLLM()) {
    const config = env();
    return localChatModel({
      model: config.LOCAL_EXTRACT_MODEL ?? config.LOCAL_CHAT_MODEL,
      temperature: 0.1,
      json: true,
      timeoutMs,
    }) as unknown as GeminiModel;
  }
  return gemini().getGenerativeModel(
    {
      model: env().GEMINI_EXTRACT_MODEL,
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json",
      },
    },
    timeoutMs ? { timeout: timeoutMs } : undefined,
  );
}

export function answerModel(modelName = env().GEMINI_ANSWER_MODEL): GeminiModel {
  if (isLocalLLM()) {
    return localChatModel({ model: env().LOCAL_CHAT_MODEL, temperature: 0.2 }) as unknown as GeminiModel;
  }
  return gemini().getGenerativeModel({
    model: modelName,
    generationConfig: { temperature: 0.2 },
  });
}

export function embeddingModel(): GeminiModel {
  if (isLocalLLM()) return localEmbeddingModel() as unknown as GeminiModel;
  const modelName = env().GEMINI_EMBEDDING_MODEL;
  return gemini().getGenerativeModel({
    model: modelName,
  });
}

export function parseJsonObject<T>(raw: string): T {
  const trimmed = raw.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  const slice =
    start >= 0 && end >= 0 ? trimmed.slice(start, end + 1) : trimmed;
  return JSON.parse(slice) as T;
}
