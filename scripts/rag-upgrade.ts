import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";
import postgres from "postgres";

async function main() {
  const url = process.env.POSTGRES_URL;
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sql = postgres(url, { max: 1 });
  try {
    const script = await readFile(path.join(__dirname, "rag-upgrade.sql"), "utf8");
    await sql.unsafe(script);
    const [{ count }] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM document_chunks`;
    console.log(`✓ RAG upgrade applied (${count} chunks indexed).`);
    if (process.env.NEO4J_URI) {
      const { ensureGraphIndexes } = await import("../src/lib/graph/client");
      const { backfillConcepts, backfillFactTopicKeys } = await import("../src/lib/graph/queries");
      await ensureGraphIndexes();
      const linked = await backfillConcepts();
      const keyed = await backfillFactTopicKeys();
      console.log(`✓ Neo4j: indexes ensured, ${linked} entity mention(s) linked to concepts, ${keyed} fact(s) given a topic key.`);
    }
  } finally {
    await sql.end();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
  console.error("✗ RAG upgrade failed:", error);
  process.exit(1);
});
