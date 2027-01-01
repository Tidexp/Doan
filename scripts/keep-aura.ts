/**
 * Keep Neo4j Aura Free awake: it pauses after 72 hours without a write.
 * Writes one time stamp, on the lock node that every graph write of the app takes.
 *
 *   npm run graph:keep     # how to schedule it: README-VI.md
 */
import "dotenv/config";

const now = () => new Date().toLocaleString("vi-VN");

async function main() {
  const { graphTransaction } = await import("../src/lib/graph/client");
  await graphTransaction(async () => undefined);
  console.log(`${now()} · Đã ghi vào Neo4j, 72 giờ được tính lại từ bây giờ.`);
  process.exit(0);
}

main().catch((error) => {
  console.error(`${now()} · Chưa ghi được vào Neo4j:`, error instanceof Error ? error.message : error);
  process.exit(1);
});
