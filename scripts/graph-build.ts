/**
 * Build the GraphRAG index: entity resolution, concept graph, hierarchical
 * Leiden communities and LLM community reports.
 *
 *   npm run graph:build                 # communities + reports (reuses unchanged reports)
 *   npm run graph:build -- --reextract  # first re-extract entities/relations of every document
 *   npm run graph:build -- --no-llm-resolve
 */
import "dotenv/config";

async function main() {
  const args = process.argv.slice(2);
  const { buildGraphIndex, reextractGraph } = await import("../src/lib/graph/graphrag");
  const started = Date.now();
  if (args.includes("--reextract")) {
    console.log("0. Trích xuất lại thực thể và quan hệ");
    await reextractGraph();
  }
  const stats = await buildGraphIndex({ resolveWithLlm: !args.includes("--no-llm-resolve") });
  console.log(JSON.stringify(stats, null, 1));
  console.log(`Tổng thời gian: ${((Date.now() - started) / 1000).toFixed(0)} s`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
