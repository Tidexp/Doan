import { env } from "@/lib/env";

/**
 * Self-hosted model server speaking the OpenAI-compatible API (Ollama, vLLM,
 * LM Studio, llama.cpp server). Mirrors the small part of the Gemini SDK the
 * RAG pipeline uses, so callers stay provider-agnostic.
 */

/** pgvector column width; shorter local vectors are zero-padded (cosine is unchanged). */
const STORED_DIMENSIONS = 3072;

class LocalModelError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Part = { text?: string; inlineData?: unknown; fileData?: unknown };
type Prompt = string | (string | Part)[];

function promptText(prompt: Prompt) {
  if (typeof prompt === "string") return prompt;
  return prompt
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.text !== undefined) return part.text;
      throw new Error("Local models only accept text input (OCR needs LLM_PROVIDER=gemini).");
    })
    .join("\n");
}

async function call(path: string, body: unknown, options: { timeoutMs?: number; signal?: AbortSignal } = {}) {
  const config = env();
  const signals = [options.signal, options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined].filter(
    (s): s is AbortSignal => Boolean(s),
  );
  const response = await fetch(`${config.LOCAL_LLM_URL.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.LOCAL_LLM_API_KEY}`,
    },
    body: JSON.stringify(body),
    signal: signals.length ? AbortSignal.any(signals) : undefined,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new LocalModelError(`Local model server ${response.status}: ${detail.slice(0, 300)}`, response.status);
  }
  return response;
}

type ChatOptions = { model: string; temperature: number; json?: boolean; timeoutMs?: number };

function chatBody(options: ChatOptions, prompt: Prompt, stream: boolean) {
  return {
    model: options.model,
    temperature: options.temperature,
    stream,
    messages: [{ role: "user", content: promptText(prompt) }],
    ...(options.json ? { response_format: { type: "json_object" } } : {}),
  };
}

export function localChatModel(options: ChatOptions) {
  return {
    async generateContent(prompt: Prompt) {
      const response = await call("/chat/completions", chatBody(options, prompt, false), {
        timeoutMs: options.timeoutMs,
      });
      const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
      const text = data.choices?.[0]?.message?.content ?? "";
      return { response: { text: () => text } };
    },

    async generateContentStream(prompt: Prompt, requestOptions?: { signal?: AbortSignal }) {
      const response = await call("/chat/completions", chatBody(options, prompt, true), {
        signal: requestOptions?.signal,
      });
      const body = response.body;
      if (!body) throw new LocalModelError("Local model server returned no stream", 502);
      async function* stream() {
        const reader = body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const payload = line.replace(/^data:\s*/, "").trim();
            if (!payload || payload === "[DONE]") continue;
            const delta = (JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] })
              .choices?.[0]?.delta?.content;
            if (delta) yield { text: () => delta };
          }
        }
      }
      return { stream: stream() };
    },
  };
}

type EmbedRequest = { content: { parts: { text: string }[] } };

function pad(vector: number[]) {
  if (vector.length > STORED_DIMENSIONS) {
    throw new Error(`Embedding has ${vector.length} dims; the database stores at most ${STORED_DIMENSIONS}.`);
  }
  return vector.length === STORED_DIMENSIONS
    ? vector
    : [...vector, ...new Array<number>(STORED_DIMENSIONS - vector.length).fill(0)];
}

async function embed(texts: string[]) {
  const response = await call("/embeddings", { model: env().LOCAL_EMBEDDING_MODEL, input: texts });
  const data = (await response.json()) as { data: { index: number; embedding: number[] }[] };
  return [...data.data].sort((a, b) => a.index - b.index).map((item) => pad(item.embedding));
}

const textOf = (request: EmbedRequest) => request.content.parts.map((p) => p.text).join("\n");

/** Task types are a Gemini feature; local embedders ignore them. */
export function localEmbeddingModel() {
  return {
    async embedContent(request: EmbedRequest) {
      const [values] = await embed([textOf(request)]);
      return { embedding: { values } };
    },
    async batchEmbedContents({ requests }: { requests: EmbedRequest[] }) {
      const vectors = await embed(requests.map(textOf));
      return { embeddings: vectors.map((values) => ({ values })) };
    },
  };
}
