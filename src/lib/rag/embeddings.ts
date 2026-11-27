import pLimit from "p-limit";
import { TaskType, type EmbedContentRequest } from "@google/generative-ai";
import { env } from "@/lib/env";
import { embeddingModel } from "@/lib/llm/gemini";

const MAX_INPUT_CHARS = 8000;
// Gemini batchEmbedContents accepts at most 100 requests per call.
const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 4;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

/** Identifies the vector space of new embeddings, e.g. "local:bge-m3". */
export function currentEmbeddingModel() {
  const config = env();
  return config.LLM_PROVIDER === "local"
    ? `local:${config.LOCAL_EMBEDDING_MODEL}`
    : `gemini:${config.GEMINI_EMBEDDING_MODEL}`;
}

export type EmbedPurpose = "document" | "query";

// Flipped to false the first time the model rejects task types, so we stop
// sending them for the rest of the process lifetime.
let taskTypesSupported = true;

function shouldSendTaskTypes() {
  return taskTypesSupported && env().EMBED_TASK_TYPES;
}

function buildRequest(
  text: string,
  purpose: EmbedPurpose,
  withTaskType: boolean,
): EmbedContentRequest {
  return {
    content: { role: "user", parts: [{ text: text.slice(0, MAX_INPUT_CHARS) }] },
    ...(withTaskType
      ? {
          taskType:
            purpose === "query" ? TaskType.RETRIEVAL_QUERY : TaskType.RETRIEVAL_DOCUMENT,
        }
      : {}),
  };
}

function httpStatus(error: unknown) {
  if (typeof error === "object" && error && "status" in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}

function looksLikeTaskTypeRejection(error: unknown) {
  return (
    httpStatus(error) === 400 &&
    /task[_ ]?type/i.test(error instanceof Error ? error.message : String(error))
  );
}

async function withRetry<T>(run: (withTaskType: boolean) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const withTaskType = shouldSendTaskTypes();
    try {
      return await run(withTaskType);
    } catch (error) {
      if (withTaskType && looksLikeTaskTypeRejection(error)) {
        console.warn("Embedding model rejected taskType; continuing without it.");
        taskTypesSupported = false;
        continue;
      }
      const status = httpStatus(error);
      if (!status || !RETRYABLE_STATUSES.has(status) || attempt >= MAX_ATTEMPTS) {
        throw error;
      }
      const delay = 1000 * 2 ** (attempt - 1) + Math.random() * 250;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export async function embedText(
  text: string,
  purpose: EmbedPurpose = "document",
): Promise<number[]> {
  const values = await withRetry(async (withTaskType) => {
    const result = await embeddingModel().embedContent(
      buildRequest(text, purpose, withTaskType),
    );
    return result.embedding.values;
  });
  if (!values?.length) throw new Error("Empty embedding from Gemini");
  return values;
}

export function embedQuery(text: string) {
  return embedText(text, "query");
}

/** Embed many documents using batched requests (100 per call). */
export async function embedMany(
  texts: string[],
  purpose: EmbedPurpose = "document",
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const batches: string[][] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    batches.push(texts.slice(i, i + BATCH_SIZE));
  }

  const limit = pLimit(Math.max(1, Math.min(env().EMBED_CONCURRENCY, 3)));
  const results = await Promise.all(
    batches.map((batch) =>
      limit(() =>
        withRetry(async (withTaskType) => {
          const response = await embeddingModel().batchEmbedContents({
            requests: batch.map((text) => buildRequest(text, purpose, withTaskType)),
          });
          const vectors = response.embeddings.map((embedding) => embedding.values);
          if (vectors.length !== batch.length || vectors.some((v) => !v?.length)) {
            throw new Error("Gemini returned an incomplete embedding batch");
          }
          return vectors;
        }),
      ),
    ),
  );
  return results.flat();
}

export function cosineSimilarity(a: number[], b: number[]) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
