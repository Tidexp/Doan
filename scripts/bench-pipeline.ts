/**
 * Processing-time report by document size, from the pipeline's own step logs.
 *
 *   npm run bench:pipeline            # table + eval/pipeline-<timestamp>.csv
 *
 * Uses the latest run of each completed document (re-process documents first
 * if you changed the pipeline). Steps: parse, chunk, insert_chunks, embed,
 * extract_graph, graph_write, detect_conflicts, dedup.
 */
import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

async function main() {
  const { db } = await import("../src/lib/db");
  const { processingLogs, sources } = await import("../src/lib/db/schema");
  const { asc, eq } = await import("drizzle-orm");

  const docs = await db
    .select({
      id: sources.id,
      title: sources.title,
      pageCount: sources.pageCount,
      chunkCount: sources.chunkCount,
    })
    .from(sources)
    .where(eq(sources.status, "completed"));

  const logs = await db
    .select({
      sourceId: processingLogs.sourceId,
      step: processingLogs.step,
      durationMs: processingLogs.durationMs,
      ok: processingLogs.ok,
      createdAt: processingLogs.createdAt,
    })
    .from(processingLogs)
    .orderBy(asc(processingLogs.createdAt));

  // Latest run per document: the "parse" step starts a run.
  const runs = new Map<string, Map<string, number>>();
  for (const log of logs) {
    if (log.step === "parse") runs.set(log.sourceId, new Map());
    const run = runs.get(log.sourceId);
    if (run && log.ok) run.set(log.step, (run.get(log.step) ?? 0) + log.durationMs);
  }

  const steps = [
    "parse",
    "chunk",
    "insert_chunks",
    "embed",
    "extract_graph",
    "graph_write",
    "detect_conflicts",
    "dedup",
  ];
  const rows = docs
    .map((doc) => {
      const run = runs.get(doc.id);
      if (!run) return null;
      const total = [...run.values()].reduce((a, b) => a + b, 0);
      return { ...doc, run, total };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
    .sort((a, b) => (a.chunkCount ?? 0) - (b.chunkCount ?? 0));

  if (!rows.length) {
    console.log("Chưa có tài liệu nào có nhật ký xử lý.");
    process.exit(0);
  }

  const sec = (ms?: number) => (ms === undefined ? "-" : (ms / 1000).toFixed(1));
  console.log(
    `${"Tài liệu".padEnd(28)} ${"trang".padStart(5)} ${"đoạn".padStart(5)} ${steps.map((s) => s.slice(0, 8).padStart(9)).join("")}  tổng(s)  ms/đoạn`,
  );
  for (const row of rows) {
    console.log(
      `${row.title.slice(0, 28).padEnd(28)} ${String(row.pageCount ?? "-").padStart(5)} ${String(row.chunkCount ?? "-").padStart(5)} ${steps.map((s) => sec(row.run.get(s)).padStart(9)).join("")}  ${sec(row.total).padStart(7)}  ${row.chunkCount ? Math.round(row.total / row.chunkCount) : "-"}`,
    );
  }

  const csv = [
    ["title", "pages", "chunks", ...steps.map((s) => `${s}_ms`), "total_ms"].join(","),
    ...rows.map((row) =>
      [
        JSON.stringify(row.title),
        row.pageCount ?? "",
        row.chunkCount ?? "",
        ...steps.map((s) => row.run.get(s) ?? ""),
        row.total,
      ].join(","),
    ),
  ].join("\n");
  await mkdir(path.join(process.cwd(), "eval"), { recursive: true });
  const out = path.join(
    process.cwd(),
    "eval",
    `pipeline-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.csv`,
  );
  await writeFile(out, csv, "utf8");
  console.log(`\nĐã lưu: ${path.relative(process.cwd(), out)}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
