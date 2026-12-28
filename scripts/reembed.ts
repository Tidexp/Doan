/**
 * Make the vectors again after the embedding model, or the text that is embedded,
 * has changed. Passages, graph and reports are left as they are.
 *
 *   npm run rag:reembed              # count, write nothing
 *   npm run rag:reembed -- --apply   # write; run it again to go on after a cut
 *
 * Every vector is kept in eval/vectors.jsonl and not asked for twice.
 */
import "dotenv/config";
import { savedVectors } from "./saved-vectors";

async function main() {
  const { currentEmbeddingModel } = await import("../src/lib/rag/embeddings");
  const { renewVectors, staleChunks } = await import("../src/lib/rag/reembed");
  const saved = savedVectors(currentEmbeddingModel());
  const chunks = await staleChunks();
  const missing = chunks.filter((chunk) => !saved.get(chunk.embedded)).length;
  console.log(
    `${chunks.length} đoạn của ${new Set(chunks.map((chunk) => chunk.sourceId)).size} tài liệu còn vector kiểu cũ (kiểu mới: ${currentEmbeddingModel()}).`,
  );
  if (chunks.length) console.log(`${chunks.length - missing} vector đã có sẵn trong eval/vectors.jsonl, ${missing} vector phải tạo mới.`);
  if (chunks.length && process.argv.includes("--apply")) {
    const written = await renewVectors(chunks, saved, (n) => console.log(`  đã ghi ${n}/${chunks.length}`));
    console.log(`Đã thay ${written} vector, còn ${(await staleChunks()).length} đoạn kiểu cũ.`);
  } else if (chunks.length) {
    console.log("Chưa ghi gì. Để ghi: npm run rag:reembed -- --apply");
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  console.error("Phần đã ghi được giữ nguyên; chạy lại lệnh này để làm tiếp.");
  process.exit(1);
});
