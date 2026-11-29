/**
 * Độ trễ hỏi đáp đầu-cuối và độ đúng của câu trả lời trên bộ câu hỏi kiểm thử.
 *
 *   npx tsx scripts/bench/answer-latency.ts [số câu=20]
 *
 * Mỗi câu: truy hồi (auto) → sinh câu trả lời dạng stream như API chat.
 * Đo: thời gian truy hồi, thời gian tới chữ đầu tiên (TTFT), tổng thời gian;
 * câu trả lời "đúng" khi chứa giá trị mong đợi (so khớp bỏ dấu, bỏ khoảng trắng).
 */
import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type Case = { question: string; expectedSources: string[]; expectedText: string[]; type: string };

const norm = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9%]+/g, "");
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))] : 0;
};

async function main() {
  const n = Number(process.argv[2] ?? 20);
  const { db } = await import("../../src/lib/db");
  const { sources } = await import("../../src/lib/db/schema");
  const { inArray } = await import("drizzle-orm");
  const { retrieveContext } = await import("../../src/lib/langgraph/router");
  const { streamAnswer } = await import("../../src/lib/rag/generate");
  const { SEARCHABLE_STATUSES } = await import("../../src/lib/rag/retrieve");

  const all = JSON.parse(await readFile(path.join(process.cwd(), "eval", "questions-bench.json"), "utf8")) as Case[];
  // Mẫu cố định, trải đều các loại câu hỏi.
  const cases = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / n)) === 0).slice(0, n);
  const allowed = (
    await db.select({ id: sources.id }).from(sources).where(inArray(sources.status, [...SEARCHABLE_STATUSES]))
  ).map((r) => r.id);

  const rows: Array<{ q: string; type: string; retrieveMs: number; ttftMs: number; totalMs: number; correct: boolean; route: string }> = [];
  for (const c of cases) {
    const t0 = performance.now();
    const context = await retrieveContext({ question: c.question, allowedSourceIds: allowed, mode: "auto" });
    const t1 = performance.now();
    let ttft = 0;
    let answer = "";
    for await (const part of streamAnswer(c.question, context.chunks)) {
      if (!ttft) ttft = performance.now() - t0;
      answer += part;
    }
    const total = performance.now() - t0;
    const correct = c.expectedText.some((v) => norm(answer).includes(norm(v)));
    rows.push({ q: c.question, type: c.type, retrieveMs: Math.round(t1 - t0), ttftMs: Math.round(ttft), totalMs: Math.round(total), correct, route: context.route });
    process.stdout.write(correct ? "." : "x");
  }
  console.log();
  const col = (k: "retrieveMs" | "ttftMs" | "totalMs") => rows.map((r) => r[k]);
  console.log(`${rows.length} câu · trả lời đúng ${rows.filter((r) => r.correct).length}/${rows.length}`);
  for (const k of ["retrieveMs", "ttftMs", "totalMs"] as const) {
    console.log(`${k.padEnd(11)} p50 ${pct(col(k), 0.5)} ms · p95 ${pct(col(k), 0.95)} ms`);
  }
  for (const r of rows.filter((x) => !x.correct)) console.log(`  ✗ [${r.type}/${r.route}] ${r.q}`);
  const out = path.join(process.cwd(), "eval", `answers-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  await writeFile(out, JSON.stringify(rows, null, 1), "utf8");
  console.log(`Đã lưu: ${path.relative(process.cwd(), out)}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
