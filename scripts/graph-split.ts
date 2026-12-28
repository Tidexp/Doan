/**
 * Undo merged names that src/lib/graph/merge-groups.ts would not merge today.
 *
 *   npm run graph:split              # list them, write nothing
 *   npm run graph:split -- --apply   # split them, then: npm run graph:build -- --no-llm-resolve
 */
import "dotenv/config";

async function main() {
  const apply = process.argv.includes("--apply");
  const { plannedSplits, splitWrongMerges } = await import("../src/lib/graph/undo-merges");
  const concepts = await (apply ? splitWrongMerges() : plannedSplits());
  for (const { key, kept, split } of concepts) {
    console.log(`\n${key}`);
    for (const { name, mentions } of kept) if (name !== key) console.log(`  = ${name} (${mentions} lần nhắc)`);
    for (const { names, mentions, reason } of split) console.log(`  ≠ ${names.join(" = ")} (${mentions} lần nhắc): ${reason}`);
  }
  const count = (names: (concept: (typeof concepts)[number]) => number) => concepts.reduce((sum, concept) => sum + names(concept), 0);
  const [split, kept] = [count((c) => c.split.reduce((n, part) => n + part.names.length, 0)), count((c) => c.kept.length - 1)];
  console.log(`\n${split} tên ${apply ? "đã" : "sẽ"} tách ra (≠), ${kept} tên vẫn gộp (=), từ ${concepts.length} khái niệm.`);
  if (split) console.log(apply ? "Tiếp theo: npm run graph:build -- --no-llm-resolve" : "Chưa ghi gì. Để tách: npm run graph:split -- --apply");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
