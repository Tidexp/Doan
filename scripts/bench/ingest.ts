/**
 * Nạp bộ tài liệu kiểm thử (eval/bench-corpus) theo đợt và đo thời gian xử lý thực tế.
 *
 *   npx tsx scripts/bench/ingest.ts --wave=1      # nạp đợt 1, xử lý ngay trong tiến trình này (2 tài liệu song song như worker)
 *   npx tsx scripts/bench/ingest.ts --wave=1 --queue   # đẩy vào hàng đợi, chờ worker xử lý
 *   npx tsx scripts/bench/ingest.ts --wait        # chỉ chờ / báo cáo các tài liệu đang xử lý
 *   npx tsx scripts/bench/ingest.ts --retry-failed  # xử lý lại các tài liệu kiểm thử bị lỗi
 *   npx tsx scripts/bench/ingest.ts --clean       # xoá mọi tài liệu kiểm thử (Postgres + Neo4j)
 *
 * Mặc định không qua hàng đợi chung, để worker khác đang chạy không lấy mất việc và
 * làm lệch số đo; --queue cần worker đang chạy (npm run worker). Đi đúng đường của API tải lên: lưu tệp,
 * tạo bản ghi sources + quyền phòng ban, đẩy việc vào hàng đợi BullMQ.
 * Kết quả: eval/ingest-<thời điểm>.json (thời gian tổng, thông lượng, từng bước).
 */
import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type Entry = { file: string; title: string; department: string; wave: number; format: string };

const CORPUS = path.join(process.cwd(), "eval", "bench-corpus");
const MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
};
const MARK = "BENCHDOC-"; // tên tệp lưu trong uploads/ đánh dấu tài liệu kiểm thử

async function main() {
  const { db } = await import("../../src/lib/db");
  const schema = await import("../../src/lib/db/schema");
  const { eq, inArray, like, sql } = await import("drizzle-orm");
  const { env } = await import("../../src/lib/env");
  const { enqueueDocumentJob, getDocumentQueue, getRedis } = await import("../../src/lib/queue/queues");
  const { sources, sourcePermissions, departments, users, processingLogs, documentChunks } = schema;

  const args = process.argv.slice(2);
  const viaQueue = args.includes("--queue");
  const wave = Number(args.find((a) => a.startsWith("--wave="))?.slice(7) ?? 0);
  const benchPattern = `%${MARK}%`;

  if (args.includes("--clean")) {
    const rows = await db.select({ id: sources.id }).from(sources).where(like(sources.fileUrl, benchPattern));
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      const { deleteGraphBySourceId } = await import("../../src/lib/graph/queries");
      for (const id of ids) await deleteGraphBySourceId(id).catch(() => undefined);
      await db.delete(sources).where(inArray(sources.id, ids));
    }
    console.log(`Đã xoá ${ids.length} tài liệu kiểm thử.`);
    process.exit(0);
  }

  const manifest = JSON.parse(await readFile(path.join(CORPUS, "manifest.json"), "utf8")) as Entry[];
  const [admin] = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1);
  const deptRows = await db.select({ id: departments.id, slug: departments.slug }).from(departments);
  const deptId = new Map(deptRows.map((d) => [d.slug, d.id]));

  const started = Date.now();
  const enqueued: string[] = [];
  if (wave) {
    const uploadDir = env().UPLOAD_DIR;
    await mkdir(uploadDir, { recursive: true });
    for (const entry of manifest.filter((e) => e.wave === wave)) {
      const src = path.join(CORPUS, entry.file);
      const buffer = await readFile(src);
      const contentHash = createHash("sha256").update(buffer).digest("hex");
      const [existing] = await db.select({ id: sources.id }).from(sources).where(eq(sources.contentHash, contentHash)).limit(1);
      if (existing) continue;
      const dest = path.resolve(uploadDir, `${MARK}${randomUUID()}-${entry.file}`);
      await copyFile(src, dest);
      const departmentId = deptId.get(entry.department) ?? null;
      const [row] = await db
        .insert(sources)
        .values({
          title: entry.title,
          fileUrl: dest,
          mimeType: MIME[entry.format],
          contentHash,
          uploadedBy: admin.id,
          departmentId,
          status: "queued",
        })
        .returning({ id: sources.id });
      if (departmentId) await db.insert(sourcePermissions).values({ sourceId: row.id, departmentId });
      if (viaQueue) await enqueueDocumentJob(row.id);
      enqueued.push(row.id);
    }
    console.log(`Đợt ${wave}: đã tạo ${enqueued.length} tài liệu (${Date.now() - started} ms).`);
  }

  if (args.includes("--retry-failed")) {
    const failedRows = await db
      .select({ id: sources.id })
      .from(sources)
      .where(sql`${sources.fileUrl} like ${benchPattern} and ${sources.status} = 'failed'`);
    enqueued.push(...failedRows.map((r) => r.id));
    console.log(`Xử lý lại ${enqueued.length} tài liệu lỗi.`);
  }

  let processStarted = started;
  if (enqueued.length && !viaQueue) {
    const { processSource } = await import("../../src/lib/rag/pipeline");
    const pLimit = (await import("p-limit")).default;
    const limit = pLimit(env().WORKER_CONCURRENCY); // giống worker
    processStarted = Date.now();
    await Promise.all(
      enqueued.map((id) => limit(() => processSource(id).catch((e: unknown) => console.error(`✗ ${id}:`, e)))),
    );
  }

  // Theo dõi mọi tài liệu kiểm thử chưa xong.
  const pending = async () =>
    db
      .select({ status: sources.status, n: sql<number>`count(*)::int` })
      .from(sources)
      .where(like(sources.fileUrl, benchPattern))
      .groupBy(sources.status);
  for (;;) {
    const counts = await pending();
    const left = counts.filter((c) => !["completed", "failed"].includes(c.status)).reduce((a, c) => a + c.n, 0);
    const line = counts.map((c) => `${c.status}=${c.n}`).join(" ");
    process.stdout.write(`\r[${Math.round((Date.now() - started) / 1000)}s] ${line}      `);
    if (left === 0) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const wallMs = Date.now() - processStarted;
  console.log();

  // Báo cáo cho các tài liệu của đợt này (hoặc toàn bộ tài liệu kiểm thử khi --wait).
  const ids = enqueued.length
    ? enqueued
    : (await db.select({ id: sources.id }).from(sources).where(like(sources.fileUrl, benchPattern))).map((r) => r.id);
  const docs = await db
    .select({ id: sources.id, title: sources.title, status: sources.status, chunks: sources.chunkCount, pages: sources.pageCount, error: sources.errorMessage })
    .from(sources)
    .where(inArray(sources.id, ids));
  const logs = await db
    .select({ sourceId: processingLogs.sourceId, step: processingLogs.step, ms: processingLogs.durationMs, ok: processingLogs.ok, detail: processingLogs.detail })
    .from(processingLogs)
    .where(inArray(processingLogs.sourceId, ids));
  const steps: Record<string, { total: number; n: number; max: number; failed: number }> = {};
  for (const log of logs) {
    const s = (steps[log.step] ??= { total: 0, n: 0, max: 0, failed: 0 });
    s.total += log.ms;
    s.n += 1;
    s.max = Math.max(s.max, log.ms);
    if (!log.ok) s.failed += 1;
  }
  const chunks = docs.reduce((a, d) => a + (d.chunks ?? 0), 0);
  const failed = docs.filter((d) => d.status === "failed");
  const [corpus] = await db
    .select({ docs: sql<number>`count(distinct ${documentChunks.sourceId})::int`, chunks: sql<number>`count(*)::int` })
    .from(documentChunks);
  const conflicts = await db.select({ n: sql<number>`count(*)::int` }).from(schema.conflictFlags);
  const dups = await db.select({ n: sql<number>`count(*)::int` }).from(schema.duplicateFlags);

  // Độ phủ đồ thị: đoạn có ít nhất một thực thể hoặc sự kiện trong Neo4j.
  let graphChunks = 0;
  const { getNeo4j } = await import("../../src/lib/graph/client");
  const neo = getNeo4j();
  if (neo) {
    const res = await neo.executeQuery(
      `CALL { MATCH (e:Entity) WHERE e.sourceId IN $ids RETURN e.chunkId AS c
              UNION MATCH (f:Fact) WHERE f.sourceId IN $ids RETURN f.chunkId AS c }
       RETURN count(DISTINCT c) AS n`,
      { ids },
    );
    graphChunks = Number(res.records[0].get("n"));
  }
  const extractRequests = logs
    .filter((l) => l.step === "extract_graph")
    .reduce((a, l) => a + Number((l as { detail?: { requests?: number } }).detail?.requests ?? 0), 0);

  console.log(`Tài liệu: ${docs.length} · đoạn: ${chunks} · lỗi: ${failed.length} · thời gian thực: ${(wallMs / 1000).toFixed(1)} s`);
  if (wave && docs.length) {
    console.log(`Thông lượng: ${(docs.length / (wallMs / 60000)).toFixed(1)} tài liệu/phút · ${(chunks / (wallMs / 60000)).toFixed(0)} đoạn/phút`);
  }
  // Tới khi tìm được = parse + chunk + insert_chunks + embed (trạng thái vector_ready).
  const searchable = new Map<string, number>();
  for (const l of logs) {
    if (["parse", "chunk", "insert_chunks", "embed"].includes(l.step)) {
      searchable.set(l.sourceId, (searchable.get(l.sourceId) ?? 0) + l.ms);
    }
  }
  const toSearchable = [...searchable.values()].sort((a, b) => a - b);
  const totalPerDoc = new Map<string, number>();
  for (const l of logs) totalPerDoc.set(l.sourceId, (totalPerDoc.get(l.sourceId) ?? 0) + l.ms);
  const totals = [...totalPerDoc.values()].sort((a, b) => a - b);
  const median = (xs: number[]) => (xs.length ? xs[Math.floor((xs.length - 1) / 2)] : 0);
  console.log(`Trung vị mỗi tài liệu: tới khi tìm được ${(median(toSearchable) / 1000).toFixed(1)} s · tổng các bước ${(median(totals) / 1000).toFixed(1)} s`);
  console.log(`Độ phủ đồ thị: ${graphChunks}/${chunks} đoạn (${chunks ? ((100 * graphChunks) / chunks).toFixed(0) : 0}%) · lượt gọi trích xuất: ${extractRequests || "không ghi"}`);
  console.log(`Kho sau đợt: ${corpus.docs} tài liệu, ${corpus.chunks} đoạn · mâu thuẫn: ${conflicts[0].n} · cặp trùng: ${dups[0].n}`);
  console.log(`\n${"Bước".padEnd(18)}${"tổng (s)".padStart(10)}${"TB (ms)".padStart(10)}${"max (ms)".padStart(10)}${"lỗi".padStart(6)}`);
  for (const [step, s] of Object.entries(steps)) {
    console.log(`${step.padEnd(18)}${(s.total / 1000).toFixed(1).padStart(10)}${Math.round(s.total / s.n).toString().padStart(10)}${s.max.toString().padStart(10)}${s.failed.toString().padStart(6)}`);
  }
  for (const f of failed) console.log(`  ✗ ${f.title}: ${f.error}`);

  const out = path.join(process.cwd(), "eval", `ingest-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  await writeFile(
    out,
    JSON.stringify({ wave, wallMs, docs, steps, graphChunks, extractRequests, corpus, conflicts: conflicts[0].n, duplicates: dups[0].n }, null, 1),
    "utf8",
  );
  console.log(`\nĐã lưu: ${path.relative(process.cwd(), out)}`);
  await getDocumentQueue().close();
  getRedis().disconnect();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
