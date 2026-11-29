/**
 * Retrieval evaluation — compares retrieval configurations on the same questions.
 *
 *   npm run eval:rag                                   # eval/questions.json, modes vector-only + auto
 *   npm run eval:rag -- eval/my.json --modes=vector-only,vector,graph,hybrid,auto
 *
 * questions.json:
 * [
 *   { "question": "Nhân viên được nghỉ phép bao nhiêu ngày?",
 *     "expectedSources": ["Quy chế nhân sự"],   // title substrings (any match = relevant)
 *     "expectedText": ["12 ngày"],              // optional: chunk must also contain one of these
 *     "type": "factual" }                        // optional label, reported per type
 * ]
 *
 * Modes: vector-only = embedding search alone (baseline); vector / graph / hybrid =
 * forced route of the full pipeline; auto = full pipeline with automatic routing.
 * Reports hit@1, hit@3, hit@k, MRR and latency; writes eval/results-<timestamp>.json.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type EvalCase = {
  question: string;
  expectedSources?: string[];
  expectedText?: string[];
  type?: string;
};

type Mode = "auto" | "vector-only" | "vector" | "graph" | "hybrid";
const ALL_MODES: Mode[] = ["vector-only", "vector", "graph", "hybrid", "auto"];

type CaseResult = { question: string; type: string; rank: number; ms: number; route: string };

function normalize(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase();
}

function summarize(results: CaseResult[]) {
  const n = results.length || 1;
  const hits = (k: number) => results.filter((r) => r.rank >= 1 && r.rank <= k).length / n;
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  return {
    n: results.length,
    hit1: hits(1),
    hit3: hits(3),
    hitK: results.filter((r) => r.rank >= 1).length / n,
    mrr: results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / n,
    p50: latencies[Math.floor((latencies.length - 1) / 2)] ?? 0,
    p95: latencies[Math.floor((latencies.length - 1) * 0.95)] ?? 0,
  };
}

async function main() {
  // Imported lazily so dotenv runs before the DB client reads POSTGRES_URL.
  const { db } = await import("../src/lib/db");
  const { sources } = await import("../src/lib/db/schema");
  const { eq } = await import("drizzle-orm");
  const { retrieveContext } = await import("../src/lib/langgraph/router");
  const { env } = await import("../src/lib/env");
  const { retrievalHealth } = await import("../src/lib/rag/retrieve");

  const args = process.argv.slice(2);
  const file =
    args.find((arg) => !arg.startsWith("--")) ?? path.join(process.cwd(), "eval", "questions.json");
  const modesArg = args.find((arg) => arg.startsWith("--modes="))?.slice(8);
  const modes = (modesArg ? modesArg.split(",") : ["vector-only", "auto"]) as Mode[];
  const unknown = modes.filter((m) => !ALL_MODES.includes(m));
  if (unknown.length) throw new Error(`Unknown mode(s): ${unknown.join(", ")}`);

  const cases = JSON.parse(await readFile(file, "utf8")) as EvalCase[];
  const allSourceIds = (
    await db.select({ id: sources.id }).from(sources).where(eq(sources.status, "completed"))
  ).map((row) => row.id);
  const k = env().RAG_TOP_K;
  console.log(`${cases.length} câu hỏi · ${allSourceIds.length} tài liệu · top-${k} · ${modes.join(", ")}\n`);

  const report: Record<string, { summary: ReturnType<typeof summarize>; cases: CaseResult[] }> = {};

  const out = path.join(
    process.cwd(),
    "eval",
    `results-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`,
  );
  // Written after every mode, so a run cut short (quota, network) keeps what it measured.
  const save = async (data: typeof report) => {
    await mkdir(path.join(process.cwd(), "eval"), { recursive: true });
    await writeFile(out, JSON.stringify({ file, k, modes, report: data }, null, 2), "utf8");
  };

  for (const mode of modes) {
    const results: CaseResult[] = [];
    for (const testCase of cases) {
      const started = performance.now();
      const context = await retrieveContext({
        question: testCase.question,
        allowedSourceIds: allSourceIds,
        mode,
      });
      const rank =
        context.chunks.findIndex((chunk) => {
          const sourceOk =
            !testCase.expectedSources?.length ||
            testCase.expectedSources.some((t) => normalize(chunk.title).includes(normalize(t)));
          const textOk =
            !testCase.expectedText?.length ||
            testCase.expectedText.some((t) => normalize(chunk.content).includes(normalize(t)));
          return sourceOk && textOk;
        }) + 1;
      if (retrievalHealth.vectorFailures) {
        // A run without vector search measures something else: stop, keep what is done.
        console.error(`\n✗ Tìm kiếm vector lỗi, dừng đánh giá: ${retrievalHealth.lastError}`);
        await save(report);
        process.exit(1);
      }
      results.push({
        question: testCase.question,
        type: testCase.type ?? "-",
        rank,
        ms: Math.round(performance.now() - started),
        route: context.route,
      });
      process.stdout.write(rank ? "." : "x");
    }
    report[mode] = { summary: summarize(results), cases: results };
    const s = report[mode].summary;
    process.stdout.write(
      `  ${mode}: hit@1 ${(s.hit1 * 100).toFixed(1)}% · hit@3 ${(s.hit3 * 100).toFixed(1)}% · MRR ${s.mrr.toFixed(3)} · p50 ${s.p50} ms\n`,
    );
    await save(report);
  }

  const pct = (v: number) => `${(v * 100).toFixed(1)}%`.padStart(7);
  console.log(`\n${"Cấu hình".padEnd(12)} hit@1   hit@3   hit@${k}     MRR   p50 ms   p95 ms`);
  for (const mode of modes) {
    const s = report[mode].summary;
    console.log(
      `${mode.padEnd(12)}${pct(s.hit1)} ${pct(s.hit3)} ${pct(s.hitK)}   ${s.mrr.toFixed(3)} ${String(s.p50).padStart(8)} ${String(s.p95).padStart(8)}`,
    );
  }

  const types = [...new Set(cases.map((c) => c.type ?? "-"))];
  if (types.length > 1) {
    console.log("\nhit@3 theo loại câu hỏi:");
    console.log(`${"Loại".padEnd(12)}${modes.map((m) => m.padStart(13)).join("")}`);
    for (const type of types) {
      const row = modes.map((m) => {
        const subset = report[m].cases.filter((r) => r.type === type);
        return pct(summarize(subset).hit3).padStart(13);
      });
      console.log(`${type.padEnd(12)}${row.join("")}`);
    }
  }

  const misses = report[modes[modes.length - 1]].cases.filter((r) => !r.rank);
  if (misses.length) {
    console.log(`\nTrượt (${modes[modes.length - 1]}):`);
    for (const miss of misses) console.log(`  ✗ ${miss.question}`);
  }

  console.log(`\nĐã lưu: ${path.relative(process.cwd(), out)}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
