/**
 * Build the GraphRAG index: entity resolution, concept graph, hierarchical
 * Leiden communities and LLM community reports.
 *
 *   npm run graph:build                 # communities + reports (reuses unchanged reports)
 *   npm run graph:build -- --reextract  # first re-extract entities/relations of every document
 *   npm run graph:build -- --no-llm-resolve
 *   npm run graph:build -- --prune      # allow removing more than half of the documents in the graph
 */
import "dotenv/config";

async function main() {
  const args = process.argv.slice(2);
  const { recordedBuild } = await import("../src/lib/graph/graphrag");
  const started = Date.now();
  const stats = await recordedBuild({
    reextract: args.includes("--reextract"),
    resolveWithLlm: !args.includes("--no-llm-resolve"),
    prune: args.includes("--prune"),
  });
  console.log(JSON.stringify(stats, null, 1));
  console.log(`Tổng thời gian: ${((Date.now() - started) / 1000).toFixed(0)} s`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
