/**
 * Chấm phát hiện mâu thuẫn và trùng lặp trên bộ tài liệu kiểm thử, so với
 * đáp án cài sẵn trong eval/bench-truth.json.
 *
 *   npx tsx scripts/bench/quality.ts
 *   npx tsx scripts/bench/quality.ts --rededup    # xoá cờ trùng lặp rồi chạy lại dedup cho mọi tài liệu kiểm thử
 *   npx tsx scripts/bench/quality.ts --redetect   # chạy lại bước phát hiện mâu thuẫn trên đồ thị hiện có rồi chấm
 *
 * Mâu thuẫn: một cờ đúng khi nối đúng cặp tài liệu 2024/2025 của cùng quy định
 * và nêu giá trị cũ/mới. Cờ giữa ba chi nhánh (khác phạm vi) là báo nhầm.
 * Trùng lặp: tính theo cặp tài liệu.
 */
import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Truth = {
  conflicts: { left: string; right: string; clause: string; old: string; new: string }[];
  duplicates: { left: string; right: string }[];
};

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9%]+/g, "");
const pairKey = (a: string, b: string) => [a, b].sort().join(" ⟷ ");

async function main() {
  const { db } = await import("../../src/lib/db");
  const { conflictFlags, duplicateFlags, sources } = await import("../../src/lib/db/schema");
  const { like } = await import("drizzle-orm");
  const truth = JSON.parse(await readFile(path.join(process.cwd(), "eval", "bench-truth.json"), "utf8")) as Truth;

  const bench = await db.select({ id: sources.id, title: sources.title }).from(sources).where(like(sources.fileUrl, "%BENCHDOC-%"));
  const title = new Map(bench.map((s) => [s.id, s.title]));
  if (process.argv.includes("--redetect")) {
    const { detectConflicts } = await import("../../src/lib/graph/cross-document-conflicts");
    const { documentChunks } = await import("../../src/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const started = Date.now();
    for (const s of bench) {
      const chunks = await db.select({ id: documentChunks.id }).from(documentChunks).where(eq(documentChunks.sourceId, s.id));
      await detectConflicts(s.id, [], chunks.map((c) => c.id));
    }
    console.log(`Đã chạy lại phát hiện mâu thuẫn cho ${bench.length} tài liệu (${((Date.now() - started) / 1000).toFixed(0)} s)
`);
  }
  if (process.argv.includes("--rededup")) {
    const { flagNearDuplicates } = await import("../../src/lib/rag/dedup");
    const { inArray } = await import("drizzle-orm");
    await db.delete(duplicateFlags).where(inArray(duplicateFlags.leftSourceId, bench.map((s) => s.id)));
    const started = Date.now();
    for (const s of bench) await flagNearDuplicates(s.id);
    console.log(`Đã chạy lại dedup cho ${bench.length} tài liệu (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  const present = new Set(bench.map((s) => s.title));

  // ---- Mâu thuẫn
  const flags = (await db.select().from(conflictFlags)).filter(
    (f) => title.has(f.leftSourceId) && title.has(f.rightSourceId) && f.leftSourceId !== f.rightSourceId,
  );
  const expected = truth.conflicts.filter((c) => present.has(c.left) && present.has(c.right));
  const found = new Set<number>();
  let truePositive = 0;
  const falsePositives: string[] = [];
  // Một mâu thuẫn có thể được báo hai lần (khi nạp tài liệu thứ hai, và khi xử lý lại tài liệu thứ nhất).
  for (const f of flags) {
    const a = title.get(f.leftSourceId)!;
    const b = title.get(f.rightSourceId)!;
    const text = norm(`${f.leftText} ${f.rightText}`);
    const match = expected.findIndex(
      (c) => pairKey(c.left, c.right) === pairKey(a, b) && text.includes(norm(c.old)) && text.includes(norm(c.new)),
    );
    if (match >= 0) {
      truePositive += 1;
      found.add(match);
    } else {
      falsePositives.push(`${a} ⟷ ${b}: "${f.leftText}" / "${f.rightText}"`);
    }
  }
  const precision = flags.length ? truePositive / flags.length : 1;
  const recall = expected.length ? found.size / expected.length : 1;
  console.log(`Mâu thuẫn: ${flags.length} cờ · đúng ${truePositive} · báo nhầm ${falsePositives.length}`);
  console.log(`  precision ${(precision * 100).toFixed(0)}% · recall ${found.size}/${expected.length} (${(recall * 100).toFixed(0)}%)`);
  const missed = expected.filter((_, i) => !found.has(i));
  for (const m of missed) console.log(`  ✗ sót: ${m.left} – ${m.clause}: ${m.old} → ${m.new}`);
  for (const fp of falsePositives.slice(0, 8)) console.log(`  ! nhầm: ${fp}`);

  // ---- Trùng lặp (theo cặp tài liệu)
  const dupRows = (await db.select().from(duplicateFlags)).filter((d) => title.has(d.leftSourceId) && title.has(d.rightSourceId));
  const dupPairs = new Set(dupRows.map((d) => pairKey(title.get(d.leftSourceId)!, title.get(d.rightSourceId)!)));
  const truthPairs = new Set(
    truth.duplicates.filter((d) => present.has(d.left) && present.has(d.right)).map((d) => pairKey(d.left, d.right)),
  );
  const dupTp = [...dupPairs].filter((p) => truthPairs.has(p)).length;
  // Hai phiên bản của cùng quy định chung các Điều không đổi: trùng một phần là đúng.
  const versionPair = (p: string) => /ban hành năm 2024 ⟷ .*ban hành năm 2025$/.test(p) && p.split(" ⟷ ")[0].replace("2024", "2025") === p.split(" ⟷ ")[1];
  const versions = [...dupPairs].filter((p) => !truthPairs.has(p) && versionPair(p));
  const wrong = [...dupPairs].filter((p) => !truthPairs.has(p) && !versionPair(p));
  console.log(`
Trùng lặp: ${dupPairs.size} cặp tài liệu · bản sao đúng ${dupTp}/${truthPairs.size} · hai phiên bản chung Điều không đổi ${versions.length} · báo nhầm ${wrong.length}`);
  for (const p of wrong) console.log(`  ! nhầm: ${p}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
