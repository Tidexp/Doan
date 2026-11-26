import { desc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { conflictFlags, duplicateFlags, sources } from "@/lib/db/schema";

export type DuplicatePair = {
  leftSourceId: string;
  leftTitle: string;
  rightSourceId: string;
  rightTitle: string;
  similarity: number;
  chunkPairs: number;
};

export type ConflictItem = {
  id: string;
  leftSourceId: string;
  leftTitle: string;
  rightSourceId: string;
  rightTitle: string;
  leftChunkId: string | null;
  rightChunkId: string | null;
  subject: string | null;
  attribute: string | null;
  leftText: string;
  rightText: string;
  reason: string | null;
  createdAt: Date;
};

const leftSource = alias(sources, "left_source");
const rightSource = alias(sources, "right_source");

/** Near-duplicate chunk flags grouped per document pair. */
export async function listDuplicatePairs(sourceIds?: string[], limit = 50): Promise<DuplicatePair[]> {
  const rows = await db
    .select({
      leftSourceId: duplicateFlags.leftSourceId,
      leftTitle: leftSource.title,
      rightSourceId: duplicateFlags.rightSourceId,
      rightTitle: rightSource.title,
      similarity: sql<number>`max(${duplicateFlags.similarity})`,
      chunkPairs: sql<number>`count(*)::int`,
    })
    .from(duplicateFlags)
    .innerJoin(leftSource, eq(leftSource.id, duplicateFlags.leftSourceId))
    .innerJoin(rightSource, eq(rightSource.id, duplicateFlags.rightSourceId))
    .where(
      sourceIds
        ? or(inArray(duplicateFlags.leftSourceId, sourceIds), inArray(duplicateFlags.rightSourceId, sourceIds))
        : undefined,
    )
    .groupBy(duplicateFlags.leftSourceId, leftSource.title, duplicateFlags.rightSourceId, rightSource.title)
    .orderBy(desc(sql`max(${duplicateFlags.similarity})`))
    .limit(limit);
  return rows.map((row) => ({ ...row, similarity: Number(row.similarity) }));
}

/** Contradictions, optionally limited to those touching the given documents. */
export async function listConflicts(sourceIds?: string[], limit = 100): Promise<ConflictItem[]> {
  return db
    .select({
      id: conflictFlags.id,
      leftSourceId: conflictFlags.leftSourceId,
      leftTitle: leftSource.title,
      rightSourceId: conflictFlags.rightSourceId,
      rightTitle: rightSource.title,
      leftChunkId: conflictFlags.leftChunkId,
      rightChunkId: conflictFlags.rightChunkId,
      subject: conflictFlags.subject,
      attribute: conflictFlags.attribute,
      leftText: conflictFlags.leftText,
      rightText: conflictFlags.rightText,
      reason: conflictFlags.reason,
      createdAt: conflictFlags.createdAt,
    })
    .from(conflictFlags)
    .innerJoin(leftSource, eq(leftSource.id, conflictFlags.leftSourceId))
    .innerJoin(rightSource, eq(rightSource.id, conflictFlags.rightSourceId))
    .where(
      sourceIds
        ? or(inArray(conflictFlags.leftSourceId, sourceIds), inArray(conflictFlags.rightSourceId, sourceIds))
        : undefined,
    )
    .orderBy(desc(conflictFlags.createdAt))
    .limit(limit);
}

/** Contradictions touching any of the given chunks (used to warn inside answers). */
export async function listConflictsForChunks(chunkIds: string[], limit = 20): Promise<ConflictItem[]> {
  if (chunkIds.length === 0) return [];
  return db
    .select({
      id: conflictFlags.id,
      leftSourceId: conflictFlags.leftSourceId,
      leftTitle: leftSource.title,
      rightSourceId: conflictFlags.rightSourceId,
      rightTitle: rightSource.title,
      leftChunkId: conflictFlags.leftChunkId,
      rightChunkId: conflictFlags.rightChunkId,
      subject: conflictFlags.subject,
      attribute: conflictFlags.attribute,
      leftText: conflictFlags.leftText,
      rightText: conflictFlags.rightText,
      reason: conflictFlags.reason,
      createdAt: conflictFlags.createdAt,
    })
    .from(conflictFlags)
    .innerJoin(leftSource, eq(leftSource.id, conflictFlags.leftSourceId))
    .innerJoin(rightSource, eq(rightSource.id, conflictFlags.rightSourceId))
    .where(or(inArray(conflictFlags.leftChunkId, chunkIds), inArray(conflictFlags.rightChunkId, chunkIds)))
    .limit(limit);
}
