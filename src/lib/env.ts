import { z } from "zod";

const envSchema = z.object({
  POSTGRES_URL: z.string().min(1),
  AUTH_SECRET: z.string().min(1),
  AUTH_URL: z.string().optional(),
  AUTH_GOOGLE_ID: z.string().optional(),
  AUTH_GOOGLE_SECRET: z.string().optional(),
  AUTH_GOOGLE_ALLOWED_DOMAIN: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID: z.string().optional(),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  NEO4J_URI: z.string().optional(),
  NEO4J_USERNAME: z.string().optional(),
  NEO4J_PASSWORD: z.string().optional(),
  /** "gemini" (cloud API) or "local" (self-hosted OpenAI-compatible server such as Ollama). */
  LLM_PROVIDER: z.enum(["gemini", "local"]).default("gemini"),
  LOCAL_LLM_URL: z.string().default("http://localhost:11434/v1"),
  LOCAL_LLM_API_KEY: z.string().default("ollama"),
  LOCAL_CHAT_MODEL: z.string().default("qwen2.5:7b"),
  LOCAL_EXTRACT_MODEL: z.string().optional(),
  LOCAL_EMBEDDING_MODEL: z.string().default("bge-m3"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_EXTRACT_MODEL: z.string().default("gemini-2.0-flash-lite"),
  GEMINI_ANSWER_MODEL: z.string().default("gemini-2.0-flash"),
  GEMINI_ANSWER_FALLBACK_MODEL: z.string().optional(),
  GEMINI_EMBEDDING_MODEL: z.string().default("text-embedding-004"),
  EMBED_CONCURRENCY: z.coerce.number().default(6),
  EXTRACT_CONCURRENCY: z.coerce.number().default(6),
  CHUNK_MAX_CHARS: z.coerce.number().default(3500),
  CHUNK_TARGET_CHARS: z.coerce.number().default(1200),
  CHUNK_OVERLAP_CHARS: z.coerce.number().default(180),
  EMBED_TASK_TYPES: z
    .string()
    .default("true")
    .transform((value) => value !== "false"),
  RAG_MIN_SIMILARITY: z.coerce.number().default(0.45),
  RAG_TOP_K: z.coerce.number().default(6),
  RAG_RERANK: z
    .string()
    .default("true")
    .transform((value) => value !== "false"),
  ENABLE_GRAPH_EXTRACTION: z
    .string()
    .default("true")
    .transform((value) => value !== "false"),
  ENABLE_OCR: z
    .string()
    .default("true")
    .transform((value) => value !== "false"),
  /** Defaults to GEMINI_EXTRACT_MODEL. */
  GEMINI_OCR_MODEL: z.string().optional(),
  OCR_MAX_PAGES: z.coerce.number().default(200),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  UPLOAD_DIR: z.string().default("./uploads"),
});

export type AppEnv = z.infer<typeof envSchema>;

let cached: AppEnv | null = null;

export function env(): AppEnv {
  if (cached) return cached;
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${parsed.error.message}`);
  }
  cached = parsed.data;
  return cached;
}

export function isLocalLLM() {
  return process.env.LLM_PROVIDER === "local";
}

/** True when any language model is configured (cloud Gemini or a self-hosted server). */
export function hasGemini() {
  return isLocalLLM() || Boolean(process.env.GEMINI_API_KEY);
}

export function hasNeo4j() {
  return Boolean(
    process.env.NEO4J_URI &&
      process.env.NEO4J_USERNAME &&
      process.env.NEO4J_PASSWORD,
  );
}
