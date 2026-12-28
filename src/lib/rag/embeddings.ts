import pLimit from "p-limit";
import { TaskType, type EmbedContentRequest } from "@google/generative-ai";
import { env } from "@/lib/env";
import { embeddingModel } from "@/lib/llm/gemini";
import { acquireSlot, isRetryable, QuotaWaitExceeded, retryDelayMs } from "@/lib/llm/limit";

const MAX_INPUT_CHARS = 8000;
// Gemini batchEmbedContents accepts at most 100 requests per call.
const BATCH_SIZE = 100;
const MAX_ATTEMPTS = 6;

/** Identifies the vector space of new embeddings, e.g. "local:bge-m3+title"; "+title": made from passageText(). */
export function currentEmbeddingModel() {
  const config = env();
  return config.LLM_PROVIDER === "local"
    ? `local:${config.LOCAL_EMBEDDING_MODEL}+title`
    : `gemini:${config.GEMINI_EMBEDDING_MODEL}+title`;
}

/**
 * gemini-embedding-2 ignores `taskType`: it reads the task and the title from
 * the text itself (https://ai.google.dev/gemini-api/docs/embeddings).
 */
function readsTaskFromText() {
  const config = env();
  return config.LLM_PROVIDER !== "local" && config.GEMINI_EMBEDDING_MODEL.includes("embedding-2");
}

/**
 * What is embedded for a passage. Most passages do not say which branch or year
 * they belong to, only the title does: without it, the same clause of three
 * branches has nearly the same vector.
 */
export function passageText(title: string, content: string) {
  return readsTaskFromText() ? `title: ${title} | text: ${content}` : `${title}\n${content}`;
}

/** What is embedded for a question. */
export function questionText(question: string) {
  return readsTaskFromText() ? `task: search result | query: ${question}` : question;
}

export type EmbedPurpose = "document" | "query";

// Flipped to false the first time the model rejects task types, so we stop
// sending them for the rest of the process lifetime.
let taskTypesSupported = true;

function shouldSendTaskTypes() {
  return taskTypesSupported && env().EMBED_TASK_TYPES && !readsTaskFromText();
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

type RetryOptions = {
  /** Texts in the request: each counts against the per-minute embedding quota. */
  weight: number;
  attempts?: number;
  /** Interactive callers (a user's question) wait at most this long for quota. */
  maxWaitMs?: number;
};

async function withRetry<T>(
  run: (withTaskType: boolean) => Promise<T>,
  { weight, attempts = MAX_ATTEMPTS, maxWaitMs }: RetryOptions,
): Promise<T> {
  const config = env();
  const rpm = config.LLM_PROVIDER === "local" ? 0 : config.GEMINI_EMBED_RPM;
  for (let attempt = 1; ; attempt += 1) {
    const withTaskType = shouldSendTaskTypes();
    if (!(await acquireSlot(`embed:${config.GEMINI_EMBEDDING_MODEL}`, rpm, weight, maxWaitMs))) {
      throw new QuotaWaitExceeded(config.GEMINI_EMBEDDING_MODEL);
    }
    try {
      return await run(withTaskType);
    } catch (error) {
      if (withTaskType && looksLikeTaskTypeRejection(error)) {
        console.warn("Embedding model rejected taskType; continuing without it.");
        taskTypesSupported = false;
        continue;
      }
      if (attempt >= attempts || !isRetryable(error)) throw error;
      // Rate limits ask for 10-60 s; the old fixed 1-4 s backoff failed whole documents.
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(error, attempt)));
    }
  }
}

export async function embedText(
  text: string,
  purpose: EmbedPurpose = "document",
): Promise<number[]> {
  const values = await withRetry(
    async (withTaskType) => {
      const result = await embeddingModel().embedContent(
        buildRequest(text, purpose, withTaskType),
      );
      return result.embedding.values;
    },
    purpose === "query" ? { weight: 1, attempts: 2, maxWaitMs: 15_000 } : { weight: 1 },
  );
  if (!values?.length) throw new Error("Empty embedding from Gemini");
  return values;
}

/**
 * Recent query vectors, per embedding model. Repeated and regenerated questions
 * (and every retrieval mode of an evaluation run) reuse the vector instead of
 * spending the embedding quota again: the free tier allows 1 000 inputs a day.
 */
const QUERY_CACHE_SIZE = 500;
const queryCache = new Map<string, Promise<number[]>>();

const queryKey = (text: string) => `${currentEmbeddingModel()}\u0000${text.normalize("NFC").trim()}`;

/** Hand embedQuery a vector made earlier (evaluations keep theirs in a file). */
export function rememberQuery(text: string, vector: number[]) {
  queryCache.set(queryKey(text), Promise.resolve(vector));
}

export function embedQuery(text: string) {
  const key = queryKey(text);
  const cached = queryCache.get(key);
  if (cached) {
    // Map keeps insertion order: re-insert to mark as recently used.
    queryCache.delete(key);
    queryCache.set(key, cached);
    return cached;
  }
  const pending = embedText(questionText(text), "query");
  queryCache.set(key, pending);
  pending.catch(() => queryCache.delete(key));
  if (queryCache.size > QUERY_CACHE_SIZE) {
    queryCache.delete(queryCache.keys().next().value as string);
  }
  return pending;
}

/** Embed many documents using batched requests (100 per call). */
export async function embedMany(
  texts: string[],
  purpose: EmbedPurpose = "document",
): Promise<number[][]> {
  if (texts.length === 0) return [];
  // A batch must fit in one minute of quota.
  const rpm = env().GEMINI_EMBED_RPM;
  const batchSize = rpm > 0 ? Math.min(BATCH_SIZE, rpm) : BATCH_SIZE;
  const batches: string[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    batches.push(texts.slice(i, i + batchSize));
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
        }, { weight: batch.length }),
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
