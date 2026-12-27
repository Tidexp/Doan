import { eq, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { duplicateFlags } from "@/lib/db/schema";
import { markDuplicateRelation } from "@/lib/graph/queries";
import { EMBEDDING_DIMS } from "./retrieve";

const DUP_THRESHOLD = 0.92;
const NEIGHBOURS = 5;
const MIN_WORD_OVERLAP = 0.8;

const words = (text: string) =>
  new Set(text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const numbers = (text: string) =>
  (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => n.replace(/[.,]/g, "")).sort().join(" ");

/**
 * Embeddings barely see numbers: "tệp tối đa 15 MB" and "tệp tối đa 45 MB" score
 * 0.92+, as do two boilerplate paragraphs from the same template. A pair is a
 * duplicate only if it also states the same figures and shares most of its words.
 */
export function sameContent(a: string, b: string) {
  if (numbers(a) !== numbers(b)) return false;
  const wa = words(a);
  const wb = words(b);
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.max(1, wa.size + wb.size - shared) >= MIN_WORD_OVERLAP;
}

/**
 * Flag chunks of `sourceId` that nearly duplicate chunks of other documents.
 *
 * One round trip for the whole document: a LATERAL join runs the HNSW
 * nearest-neighbour scan per chunk inside the database. The previous version
 * sent one query per chunk, which cost ~5 s per document against a remote DB.
 */
export async function flagNearDuplicates(sourceId: string) {
  const dims = sql.raw(String(EMBEDDING_DIMS));
  const candidates = (await db.execute(sql`
    SELECT c.id AS left_chunk_id, n.id AS right_chunk_id, n.source_id AS right_source_id,
           1 - n.distance AS similarity, c.content AS left_content, n.content AS right_content
    FROM document_chunks c
    CROSS JOIN LATERAL (
      SELECT d.id, d.source_id, d.content,
             (d.embedding::halfvec(${dims})) <=> (c.embedding::halfvec(${dims})) AS distance
      FROM document_chunks d
      WHERE d.source_id <> c.source_id AND d.embedding IS NOT NULL
      ORDER BY (d.embedding::halfvec(${dims})) <=> (c.embedding::halfvec(${dims}))
      LIMIT ${NEIGHBOURS}
    ) n
    WHERE c.source_id = ${sourceId} AND c.embedding IS NOT NULL
      AND 1 - n.distance > ${DUP_THRESHOLD}
  `)) as unknown as Array<{
    left_chunk_id: string;
    right_chunk_id: string;
    right_source_id: string;
    similarity: number;
    left_content: string;
    right_content: string;
  }>;
  const rows = candidates.filter((row) => sameContent(row.left_content, row.right_content));

  // Unchanged chunks keep their row, so the flags of the previous run are still here.
  await db.transaction(async (tx) => {
    // One document at a time: two copies processed together would each record the same pair.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('duplicate_flags'))`);
    await tx
      .delete(duplicateFlags)
      .where(or(eq(duplicateFlags.leftSourceId, sourceId), eq(duplicateFlags.rightSourceId, sourceId)));
    if (rows.length === 0) return;
    await tx.insert(duplicateFlags).values(
      rows.map((row) => ({
        leftSourceId: sourceId,
        rightSourceId: row.right_source_id,
        leftChunkId: row.left_chunk_id,
        rightChunkId: row.right_chunk_id,
        similarity: Number(row.similarity),
      })),
    );
  });
  const related = [...new Set(rows.map((row) => row.right_source_id))];
  await Promise.all(related.map((otherId) => markDuplicateRelation(sourceId, otherId)));
  return rows.length;
}
