/**
 * Retrieval evaluation — compares retrieval configurations on the same questions.
 *
 *   npm run eval:rag                                   # eval/questions.json, modes vector-only + auto
 *   npm run eval:rag -- eval/my.json --modes=vector-only,vector,graph,hybrid,auto
 *   npm run eval:rag -- eval/my.json --no-rerank       # the search alone, no LLM call
 *
 * questions.json:
 * [
 *   { "question": "Nhân viên được nghỉ phép bao nhiêu ngày?",
 *     "expectedSources": ["Quy chế nhân sự"],   // title substrings (any match = relevant)
 *     "expectedClause": "Nghỉ phép năm",        // optional: chunk must also contain this heading
 *     "expectedText": ["12 ngày"],              // optional: and one of these values
 *     "type": "factual" }                        // optional label, reported per type
 * ]
 *
 * Modes: vector-only = embedding search alone (baseline); vector = with keyword
 * search and rerank; graph / hybrid = the same, and passages found by walking the
 * knowledge graph after the others; auto = as in the app.
 * Reports hit@1, hit@3, hit@k, MRR and latency (without the embedding of the
 * question, which is kept in eval/vectors.jsonl); writes eval/results-<timestamp>.json.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isExpected, type Expected } from "./expected";
import { savedVectors } from "./saved-vectors";

type EvalCase = Expected & { question: string; type?: string };

type Mode = "auto" | "vector-only" | "vector" | "graph" | "hybrid";
const ALL_MODES: Mode[] = ["vector-only", "vector", "graph", "hybrid", "auto"];

type CaseResult = { question: string; type: string; rank: number; ms: number; route: string; reranked: boolean };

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
  const args = process.argv.slice(2);
  if (args.includes("--no-rerank")) process.env.RAG_RERANK = "false";
  // Imported lazily so dotenv runs before the DB client reads POSTGRES_URL.
  const { db } = await import("../src/lib/db");
  const { sources } = await import("../src/lib/db/schema");
  const { eq } = await import("drizzle-orm");
  const { retrieveContext } = await import("../src/lib/langgraph/router");
  const { env } = await import("../src/lib/env");
  const { retrievalHealth } = await import("../src/lib/rag/retrieve");
  const { currentEmbeddingModel, embedQuery, questionText, rememberQuery } = await import("../src/lib/rag/embeddings");
  const { QuotaWaitExceeded } = await import("../src/lib/llm/limit");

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
  const { RAG_TOP_K: k, RAG_RERANK: rerank, GEMINI_EXTRACT_RPM: rpm, LLM_PROVIDER: provider } = env();
  // Rerank is one LLM call per question: slowly enough for the main model to take them all, as in the app.
  const paced = rerank && provider === "gemini" && rpm > 0 && modes.some((mode) => mode !== "vector-only");
  const gapMs = paced ? 60_000 / rpm : 0;
  console.log(
    `${cases.length} câu hỏi · ${allSourceIds.length} tài liệu · top-${k} · ${modes.join(", ")} · ${rerank ? "có" : "tắt"} rerank${gapMs ? ` (khoảng ${Math.ceil((cases.length * gapMs) / 60_000)} phút mỗi chế độ vì hạn mức ${rpm} lượt/phút)` : ""}\n`,
  );

  const saved = savedVectors(currentEmbeddingModel());
  /** Not part of the measurement: the vector from the file, or a new one, however long the quota takes. */
  async function prepareVector(question: string) {
    const known = saved.get(questionText(question));
    if (known) return rememberQuery(question, known);
    for (;;) {
      try {
        return saved.add(questionText(question), await embedQuery(question));
      } catch (error) {
        if (!(error instanceof QuotaWaitExceeded)) throw error;
      }
    }
  }

  const report: Record<string, { summary: ReturnType<typeof summarize>; cases: CaseResult[] }> = {};

  const out = path.join(
    process.cwd(),
    "eval",
    `results-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`,
  );
  // Written after every mode, so a run cut short (quota, network) keeps what it measured.
  const save = async (data: typeof report) => {
    await mkdir(path.join(process.cwd(), "eval"), { recursive: true });
    await writeFile(out, JSON.stringify({ file, k, rerank, modes, report: data }, null, 2), "utf8");
  };

  for (const mode of modes) {
    const results: CaseResult[] = [];
    for (const testCase of cases) {
      await prepareVector(testCase.question);
      const started = performance.now();
      const context = await retrieveContext({
        question: testCase.question,
        allowedSourceIds: allSourceIds,
        mode,
      });
      const ms = Math.round(performance.now() - started);
      // The passages after the first k were added because they contradict one of them.
      const rank = context.chunks.slice(0, k).findIndex((chunk) => isExpected(chunk, testCase)) + 1;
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
        ms,
        route: context.route,
        // Only grades can leave a question without passages.
        reranked: !context.chunks.length || context.trace.chunks.some((chunk) => chunk.reranked !== undefined),
      });
      process.stdout.write(rank ? "." : "x");
      if (mode !== "vector-only") await new Promise((resolve) => setTimeout(resolve, gapMs - ms));
    }
    report[mode] = { summary: summarize(results), cases: results };
    const s = report[mode].summary;
    process.stdout.write(
      `  ${mode}: hit@1 ${(s.hit1 * 100).toFixed(1)}% · hit@3 ${(s.hit3 * 100).toFixed(1)}% · MRR ${s.mrr.toFixed(3)} · p50 ${s.p50} ms${rerank && mode !== "vector-only" ? ` · rerank được ${results.filter((r) => r.reranked).length}/${results.length} câu` : ""}\n`,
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
