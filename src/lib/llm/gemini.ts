import { GoogleGenerativeAI } from "@google/generative-ai";
import { env, isLocalLLM } from "@/lib/env";
import { localChatModel, localEmbeddingModel } from "@/lib/llm/local";
import { firstToAnswer, paced, pooled } from "@/lib/llm/limit";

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

/**
 * "background" (worker: extraction, conflict checks) waits for a quota slot and
 * retries on 429; "interactive" (rewrite, rerank) waits for nothing: another
 * model takes over, and past its timeout the optional step is skipped.
 */
export type Pace = "background" | "interactive";

/** `timeoutMs` bounds each request, or the whole step when interactive; use a short one for optional steps (rewrite, rerank). */
export function extractModel(
  timeoutMs?: number,
  pace: Pace = timeoutMs ? "interactive" : "background",
): GeminiModel {
  if (isLocalLLM()) {
    const config = env();
    return localChatModel({
      model: config.LOCAL_EXTRACT_MODEL ?? config.LOCAL_CHAT_MODEL,
      temperature: 0.1,
      json: true,
      timeoutMs,
    }) as unknown as GeminiModel;
  }
  const config = env();
  const build = (name: string) => jsonModel(name, timeoutMs);
  const model = build(config.GEMINI_EXTRACT_MODEL);
  // Background work spreads over the pool of free models (each has its own quota);
  // interactive steps use the main model, and the others only when it cannot answer.
  const pool = backgroundModels();
  const mainFirst = [...new Set([config.GEMINI_EXTRACT_MODEL, ...pool])];
  const rpm = config.GEMINI_EXTRACT_RPM;
  model.generateContent = (request) =>
    pace === "background"
      ? pooled(pool, { rpm, attempts: 6 }, (name) => build(name).generateContent(request))
      : firstToAnswer(mainFirst, { rpm, budgetMs: timeoutMs ?? 10_000 }, (name, limit) =>
          jsonModel(name, limit).generateContent(request),
        );
  return model;
}

function jsonModel(name: string, timeoutMs?: number, temperature = 0.1) {
  return gemini().getGenerativeModel(
    { model: name, generationConfig: { temperature, responseMimeType: "application/json" } },
    timeoutMs ? { timeout: timeoutMs } : undefined,
  );
}

/**
 * The model that decides which names are the same entity. Always this one: when it
 * fails the step is skipped, since another model would draw the line elsewhere.
 */
export function resolveModel(timeoutMs: number) {
  const { LOCAL_CHAT_MODEL, LOCAL_EXTRACT_MODEL, GEMINI_RESOLVE_MODEL, GEMINI_EXTRACT_RPM } = env();
  if (isLocalLLM()) {
    const model = LOCAL_EXTRACT_MODEL ?? LOCAL_CHAT_MODEL;
    const local = localChatModel({ model, temperature: 0, json: true, timeoutMs });
    return { name: model, ask: async (prompt: string) => (await local.generateContent(prompt)).response.text() };
  }
  return {
    name: GEMINI_RESOLVE_MODEL,
    ask: async (prompt: string) => {
      const result = await paced(GEMINI_RESOLVE_MODEL, { rpm: GEMINI_EXTRACT_RPM, attempts: 4 }, () =>
        jsonModel(GEMINI_RESOLVE_MODEL, timeoutMs, 0).generateContent(prompt),
      );
      return result.response.text();
    },
  };
}

/** Interchangeable JSON-capable models for background extraction (GEMINI_BACKGROUND_MODELS). */
export function backgroundModels() {
  const config = env();
  const list = (config.GEMINI_BACKGROUND_MODELS ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return list.length ? list : [config.GEMINI_EXTRACT_MODEL];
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
  try {
    return JSON.parse(slice) as T;
  } catch (error) {
    // Models sometimes append a second object or prose after the JSON:
    // keep the first complete, brace-balanced object.
    const first = firstJsonObject(trimmed);
    if (first) return JSON.parse(first) as T;
    throw error;
  }
}

function firstJsonObject(text: string) {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}
