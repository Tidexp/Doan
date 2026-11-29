/**
 * Request pacing for the cloud LLM: a per-model sliding window (requests per
 * minute) plus retry on 429/5xx that honours the delay Gemini asks for.
 *
 * Without it a large upload exceeds the free tier's per-minute quota and the
 * failed extraction calls are silently dropped (39% of chunks in the first
 * benchmark wave lost their graph data).
 *
 * The window lives in this process only: the web app and the worker each keep
 * their own, so set GEMINI_EXTRACT_RPM a little below the real quota.
 */

const WINDOW_MS = 60_000;
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

class MinuteWindow {
  private stamps: number[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly rpm: number) {}

  /**
   * Wait until `weight` units fit in the last minute (a batch of 40 embeddings
   * counts as 40 requests on Gemini's quota); false if not within `maxWaitMs`.
   */
  acquire(maxWaitMs = Infinity, weight = 1): Promise<boolean> {
    const units = Math.min(Math.max(1, weight), this.rpm);
    const run = this.queue.then(async () => {
      const deadline = Date.now() + maxWaitMs;
      for (;;) {
        const now = Date.now();
        this.stamps = this.stamps.filter((t) => now - t < WINDOW_MS);
        if (this.stamps.length + units <= this.rpm) {
          for (let i = 0; i < units; i++) this.stamps.push(now);
          return true;
        }
        // Oldest stamps expire first; wait until enough of them have.
        const wait = this.stamps[this.stamps.length + units - this.rpm - 1] + WINDOW_MS - now + 50;
        if (now + wait > deadline) return false;
        await sleep(wait);
      }
    });
    // Callers are served in order; a caller that gave up does not block the rest.
    this.queue = run.then(() => undefined);
    return run;
  }

  /** Requests counted in the last minute (for picking the least busy model). */
  load() {
    const now = Date.now();
    return this.stamps.filter((t) => now - t < WINDOW_MS).length;
  }
}

const windows = new Map<string, MinuteWindow>();

function windowFor(model: string, rpm: number) {
  let w = windows.get(model);
  if (!w) windows.set(model, (w = new MinuteWindow(rpm)));
  return w;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function httpStatus(error: unknown) {
  if (typeof error === "object" && error && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  const match = /\[(\d{3}) [^\]]*\]/.exec(error instanceof Error ? error.message : String(error));
  return match ? Number(match[1]) : undefined;
}

/** Reserve `weight` request units on `model`'s per-minute window (no-op when rpm is 0). */
export async function acquireSlot(model: string, rpm: number, weight = 1, maxWaitMs = Infinity) {
  if (rpm <= 0) return true;
  return windowFor(model, rpm).acquire(maxWaitMs, weight);
}

/** How long to wait before retry `attempt` (1-based): Gemini's own hint, else exponential. */
export function retryDelayMs(error: unknown, attempt: number) {
  return (suggestedDelayMs(error) ?? 2000 * 2 ** (attempt - 1)) + Math.random() * 500;
}

/** Whether a failed call is worth retrying (rate limit / server error, not a daily quota). */
export function isRetryable(error: unknown) {
  const status = httpStatus(error);
  if (!status) {
    // No HTTP status: a timeout or dropped connection, worth another try
    // (on the pool, usually on a less busy model).
    return /aborted|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|network/i.test(
      error instanceof Error ? error.message : String(error),
    );
  }
  return RETRYABLE.has(status) && !isDailyQuota(error);
}

/** Gemini puts the wait in the error ("retryDelay: '3s'" / "Please retry in 3.2s"). */
function suggestedDelayMs(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  const match = /retry(?:Delay)?[^\d]{0,12}(\d+(?:\.\d+)?)\s*s/i.exec(text);
  return match ? Math.ceil(Number(match[1]) * 1000) : undefined;
}

/** A daily quota will not come back within this run: do not wait for it. */
function isDailyQuota(error: unknown) {
  return /per ?day|PerDay/i.test(error instanceof Error ? error.message : String(error));
}

export type PaceOptions = {
  /** Requests per minute for this model; 0 = unlimited. */
  rpm: number;
  /** Request units this call uses (default 1). */
  weight?: number;
  /** Give up waiting for a slot after this long (interactive steps). */
  maxWaitMs?: number;
  /** Attempts on 429/5xx (1 = no retry). */
  attempts?: number;
};

export class QuotaWaitExceeded extends Error {
  constructor(model: string) {
    super(`No ${model} request slot free in time (rate limit).`);
    this.name = "QuotaWaitExceeded";
  }
}

/** Models whose daily quota ran out, until when (ms). */
const exhaustedUntil = new Map<string, number>();

/** Gemini's daily quotas reset at midnight Pacific time. */
function nextPacificMidnight(now = Date.now()) {
  const pacific = new Date(new Date(now).toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const midnight = new Date(pacific);
  midnight.setHours(24, 5, 0, 0);
  return now + (midnight.getTime() - pacific.getTime());
}

export class AllModelsExhausted extends Error {
  constructor(models: string[]) {
    super(`Every model in the pool is out of daily quota: ${models.join(", ")}`);
    this.name = "AllModelsExhausted";
  }
}

/**
 * Run on a pool of interchangeable models, each with its own per-minute window
 * (free-tier quotas are per model): every call goes to the least busy model
 * that still has daily quota, a daily-quota error retires that model until the
 * reset, and rate-limit errors are retried. Three free flash-lite models give
 * about three times the throughput of one.
 */
export async function pooled<T>(
  models: string[],
  options: Omit<PaceOptions, "weight">,
  run: (model: string) => Promise<T>,
): Promise<T> {
  const attempts = options.attempts ?? 1;
  for (let attempt = 1; ; ) {
    const now = Date.now();
    const available = models.filter((m) => (exhaustedUntil.get(m) ?? 0) <= now);
    if (available.length === 0) throw new AllModelsExhausted(models);
    const model =
      options.rpm > 0
        ? available.reduce((best, m) => (windowFor(m, options.rpm).load() < windowFor(best, options.rpm).load() ? m : best))
        : available[attempt % available.length];
    if (!(await acquireSlot(model, options.rpm, 1, options.maxWaitMs))) throw new QuotaWaitExceeded(model);
    try {
      return await run(model);
    } catch (error) {
      if (isDailyQuota(error) && httpStatus(error) === 429) {
        exhaustedUntil.set(model, nextPacificMidnight());
        console.warn(`[llm] ${model} is out of daily quota; using the other models until the reset.`);
        continue; // does not count as an attempt: another model takes it
      }
      if (attempt >= attempts || !isRetryable(error)) throw error;
      attempt += 1;
      await sleep(retryDelayMs(error, attempt - 1));
    }
  }
}

export async function paced<T>(model: string, options: PaceOptions, run: () => Promise<T>): Promise<T> {
  const attempts = options.attempts ?? 1;
  for (let attempt = 1; ; attempt += 1) {
    if (!(await acquireSlot(model, options.rpm, options.weight, options.maxWaitMs))) {
      throw new QuotaWaitExceeded(model);
    }
    try {
      return await run();
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) throw error;
      await sleep(retryDelayMs(error, attempt));
    }
  }
}
