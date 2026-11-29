import { eq } from "drizzle-orm";
import { db } from "./index";
import { processingLogs, sources } from "./schema";

type LogRow = typeof processingLogs.$inferInsert;

/**
 * Step logs are written without holding up the pipeline: each insert is a
 * full round trip to the database (~250 ms on the hosted DB), eight per document.
 */
function writeLog(row: LogRow) {
  void db
    .insert(processingLogs)
    .values(row)
    .catch((error: unknown) => console.warn("Could not write processing log:", error));
}

export async function timedStep<T>(
  sourceId: string,
  step: string,
  fn: () => Promise<T>,
  extra?: Record<string, unknown>,
): Promise<T> {
  const label = `pipeline:${sourceId}:${step}`;
  const started = performance.now();
  console.time(label);
  try {
    const result = await fn();
    const durationMs = Math.round(performance.now() - started);
    console.timeEnd(label);
    writeLog({ sourceId, step, durationMs, ok: true, detail: extra ?? null });
    return result;
  } catch (error) {
    const durationMs = Math.round(performance.now() - started);
    console.timeEnd(label);
    writeLog({
      sourceId,
      step,
      durationMs,
      ok: false,
      detail: { ...extra, error: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
}

export async function setSourceStatus(
  sourceId: string,
  status: (typeof sources.$inferInsert)["status"],
  patch?: Partial<typeof sources.$inferInsert>,
) {
  await db
    .update(sources)
    .set({ status, updatedAt: new Date(), ...patch })
    .where(eq(sources.id, sourceId));
}
