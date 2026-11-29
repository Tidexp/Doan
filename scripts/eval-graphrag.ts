/**
 * GraphRAG vs naive RAG on corpus-wide questions, judged pairwise by an LLM,
 * following Edge et al. (2024), "From Local to Global".
 *
 *   npx tsx scripts/eval-graphrag.ts [eval/questions-global.json] [--judge=gemini-3.5-flash]
 *
 * For each question: A = naive RAG (vector search top-k, no graph), B = GraphRAG
 * global search (map-reduce over community reports). A judge model (not the
 * answering model) compares the two answers on the paper's four criteria:
 * comprehensiveness, diversity, empowerment, directness. Every pair is judged
 * twice with the order swapped; a criterion counts as a win only if both
 * orders agree, otherwise a tie. Writes eval/graphrag-<timestamp>.json.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const CRITERIA = {
  comprehensiveness: "Mức độ đầy đủ: câu trả lời bao quát mọi khía cạnh và chi tiết của câu hỏi đến đâu?",
  diversity: "Mức độ đa dạng: câu trả lời đưa ra nhiều góc nhìn, nhiều nguồn và nhận định khác nhau đến đâu?",
  empowerment: "Mức độ giúp người đọc: câu trả lời giúp người đọc hiểu và tự đưa ra nhận định có căn cứ (dẫn nguồn, giải thích) đến đâu?",
  directness: "Mức độ trực tiếp: câu trả lời đi thẳng vào câu hỏi, rõ ràng, súc tích đến đâu?",
} as const;
type Criterion = keyof typeof CRITERIA;

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--")) ?? path.join(process.cwd(), "eval", "questions-global.json");
  const judgeName = args.find((a) => a.startsWith("--judge="))?.slice(8) ?? "gemini-3.5-flash";
  const questions = JSON.parse(await readFile(file, "utf8")) as string[];

  const { db } = await import("../src/lib/db");
  const { sources } = await import("../src/lib/db/schema");
  const { eq } = await import("drizzle-orm");
  const { retrieveContext } = await import("../src/lib/langgraph/router");
  const { generateAnswer } = await import("../src/lib/rag/generate");
  const { retrievalHealth } = await import("../src/lib/rag/retrieve");
  const { gemini, parseJsonObject } = await import("../src/lib/llm/gemini");
  const { pooled } = await import("../src/lib/llm/limit");

  const allowed = (await db.select({ id: sources.id }).from(sources).where(eq(sources.status, "completed"))).map((r) => r.id);
  console.log(`${questions.length} câu hỏi · ${allowed.length} tài liệu · giám khảo: ${judgeName}\n`);

  const answer = async (question: string, mode: "vector-only" | "global") => {
    const started = performance.now();
    const context = await retrieveContext({ question, allowedSourceIds: allowed, mode });
    const { answer: text } = await generateAnswer(question, context.chunks, [], context.graphContext);
    return { text, route: context.route, ms: Math.round(performance.now() - started), sources: new Set(context.chunks.map((c) => c.sourceId)).size };
  };

  const judgeOnce = async (question: string, first: string, second: string) => {
    const prompt = `Bạn là giám khảo đánh giá hai câu trả lời cho cùng một câu hỏi về bộ tài liệu nội bộ của doanh nghiệp.
Với MỖI tiêu chí, chọn câu trả lời tốt hơn ("1" hoặc "2") hoặc "hoà" nếu ngang nhau, kèm lý do ngắn.
Đánh giá nội dung, không ưu tiên câu trả lời dài hơn chỉ vì dài.

Tiêu chí:
${Object.entries(CRITERIA).map(([k, v]) => `- ${k}: ${v}`).join("\n")}

Câu hỏi: ${question}

Câu trả lời 1:
"""${first}"""

Câu trả lời 2:
"""${second}"""

Trả về JSON: {"comprehensiveness":{"winner":"1|2|hoà","reason":"..."},"diversity":{...},"empowerment":{...},"directness":{...}}`;
    const result = await pooled([judgeName], { rpm: 8, attempts: 4 }, (name) =>
      gemini().getGenerativeModel({ model: name, generationConfig: { temperature: 0, responseMimeType: "application/json" } }).generateContent(prompt),
    );
    return parseJsonObject<Record<Criterion, { winner?: string; reason?: string }>>(result.response.text());
  };

  const rows: Array<Record<string, unknown>> = [];
  const tally: Record<Criterion, { graphrag: number; naive: number; tie: number }> = {
    comprehensiveness: { graphrag: 0, naive: 0, tie: 0 },
    diversity: { graphrag: 0, naive: 0, tie: 0 },
    empowerment: { graphrag: 0, naive: 0, tie: 0 },
    directness: { graphrag: 0, naive: 0, tie: 0 },
  };
  for (const [i, question] of questions.entries()) {
    const naive = await answer(question, "vector-only");
    if (retrievalHealth.vectorFailures) throw new Error(`Tìm kiếm vector lỗi (${retrievalHealth.lastError}); baseline không hợp lệ.`);
    const graph = await answer(question, "global");
    if (graph.route !== "global") console.warn(`  ! câu ${i + 1}: global search không có kết quả, đã rơi về ${graph.route}`);
    // Order 1: naive first; order 2: GraphRAG first.
    const [j1, j2] = await Promise.all([judgeOnce(question, naive.text, graph.text), judgeOnce(question, graph.text, naive.text)]);
    const verdicts: Record<string, string> = {};
    for (const c of Object.keys(CRITERIA) as Criterion[]) {
      const w1 = j1[c]?.winner === "1" ? "naive" : j1[c]?.winner === "2" ? "graphrag" : "tie";
      const w2 = j2[c]?.winner === "1" ? "graphrag" : j2[c]?.winner === "2" ? "naive" : "tie";
      const v = w1 === w2 ? w1 : "tie";
      tally[c][v as "graphrag" | "naive" | "tie"] += 1;
      verdicts[c] = v;
    }
    rows.push({ question, naive, graphrag: graph, verdicts, reasons: { order1: j1, order2: j2 } });
    console.log(`${i + 1}. ${question.slice(0, 60)}… ${Object.entries(verdicts).map(([k, v]) => `${k.slice(0, 5)}=${v}`).join(" ")}`);
  }

  console.log(`\n${"Tiêu chí".padEnd(18)} GraphRAG thắng  RAG thường thắng  Hoà   Tỉ lệ thắng GraphRAG*`);
  for (const [c, t] of Object.entries(tally)) {
    const decided = t.graphrag + t.naive;
    console.log(`${c.padEnd(18)} ${String(t.graphrag).padStart(14)} ${String(t.naive).padStart(17)} ${String(t.tie).padStart(5)}   ${decided ? `${((100 * t.graphrag) / decided).toFixed(0)}%` : "-"}`);
  }
  console.log("* trên các cặp có phân định (bỏ hoà)");
  const avg = (k: "naive" | "graphrag") => Math.round(rows.reduce((s, r) => s + ((r[k] as { ms: number }).ms), 0) / rows.length);
  console.log(`Độ trễ TB: RAG thường ${avg("naive")} ms · GraphRAG global ${avg("graphrag")} ms`);

  await mkdir(path.join(process.cwd(), "eval"), { recursive: true });
  const out = path.join(process.cwd(), "eval", `graphrag-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  await writeFile(out, JSON.stringify({ judge: judgeName, tally, rows }, null, 1), "utf8");
  console.log(`Đã lưu: ${path.relative(process.cwd(), out)}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
