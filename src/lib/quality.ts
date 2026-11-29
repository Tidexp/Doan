import { desc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db";
import { conflictFlags, departments, duplicateFlags, qualityReports, qualityReviews, sources } from "@/lib/db/schema";
import { factKey } from "@/lib/rag/extract";

export type ReviewStatus = "open" | "resolved" | "dismissed";

export type Review = {
  status: Exclude<ReviewStatus, "open">;
  correctSourceId: string | null;
  note: string | null;
  reviewedBy: string | null;
  reviewerName: string | null;
  reviewedAt: string;
};

export type DuplicatePair = {
  key: string;
  leftSourceId: string;
  leftTitle: string;
  rightSourceId: string;
  rightTitle: string;
  similarity: number;
  chunkPairs: number;
  status: ReviewStatus;
  review: Review | null;
};

export type ConflictItem = {
  id: string;
  key: string;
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
  status: ReviewStatus;
  review: Review | null;
};

const leftSource = alias(sources, "left_source");
const rightSource = alias(sources, "right_source");

/**
 * One key per contradiction, whichever document found it and however many chunk
 * rows repeat it: the two documents and the two values, in a fixed order.
 */
export function conflictKey(c: { leftSourceId: string; rightSourceId: string; leftText: string; rightText: string }) {
  const sides = [`${c.leftSourceId}:${factKey(c.leftText)}`, `${c.rightSourceId}:${factKey(c.rightText)}`].sort();
  return `conflict|${sides.join("|")}`;
}

export function duplicateKey(a: string, b: string) {
  return `duplicate|${[a, b].sort().join("|")}`;
}

async function reviewsFor(keys: string[]) {
  if (keys.length === 0) return new Map<string, Review>();
  const rows = await db.execute(sql`
    SELECT r.key, r.status, r.correct_source_id, r.note, r.reviewed_by, r.reviewed_at, u.name AS reviewer_name
    FROM quality_reviews r LEFT JOIN users u ON u.id = r.reviewed_by
    WHERE r.key IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
  return new Map(
    (rows as unknown as Array<Record<string, unknown>>).map((r) => [
      String(r.key),
      {
        status: r.status as Review["status"],
        correctSourceId: (r.correct_source_id as string | null) ?? null,
        note: (r.note as string | null) ?? null,
        reviewedBy: (r.reviewed_by as string | null) ?? null,
        reviewerName: (r.reviewer_name as string | null) ?? null,
        reviewedAt: new Date(r.reviewed_at as string).toISOString(),
      },
    ]),
  );
}

/** Default for lists outside the review page: everything except dismissed. */
const DEFAULT_STATUSES: ReviewStatus[] = ["open", "resolved"];

/** Near-duplicate chunk flags grouped per document pair (either direction). */
export async function listDuplicatePairs(
  sourceIds?: string[],
  limit = 50,
  statuses: ReviewStatus[] = DEFAULT_STATUSES,
): Promise<DuplicatePair[]> {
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
    .orderBy(desc(sql`max(${duplicateFlags.similarity})`));

  const merged = new Map<string, Omit<DuplicatePair, "status" | "review">>();
  for (const row of rows) {
    const key = duplicateKey(row.leftSourceId, row.rightSourceId);
    const existing = merged.get(key);
    if (existing) {
      existing.chunkPairs += row.chunkPairs;
      existing.similarity = Math.max(existing.similarity, Number(row.similarity));
    } else {
      merged.set(key, { ...row, key, similarity: Number(row.similarity) });
    }
  }
  const reviews = await reviewsFor([...merged.keys()]);
  return [...merged.values()]
    .map((pair) => {
      const review = reviews.get(pair.key) ?? null;
      return { ...pair, review, status: (review?.status ?? "open") as ReviewStatus };
    })
    .filter((pair) => statuses.includes(pair.status))
    .slice(0, limit);
}

const conflictColumns = {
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
};

type ConflictRow = Omit<ConflictItem, "key" | "status" | "review">;

/** Collapse repeated rows of one contradiction and attach its review. */
async function withReviews(rows: ConflictRow[], statuses: ReviewStatus[]) {
  const unique = new Map<string, ConflictRow & { key: string }>();
  for (const row of rows) {
    const key = conflictKey(row);
    if (!unique.has(key)) unique.set(key, { ...row, key });
  }
  const reviews = await reviewsFor([...unique.keys()]);
  return [...unique.values()]
    .map((row) => {
      const review = reviews.get(row.key) ?? null;
      return { ...row, review, status: (review?.status ?? "open") as ReviewStatus };
    })
    .filter((row) => statuses.includes(row.status));
}

/** Contradictions, optionally limited to those touching the given documents. */
export async function listConflicts(
  sourceIds?: string[],
  limit = 200,
  statuses: ReviewStatus[] = DEFAULT_STATUSES,
): Promise<ConflictItem[]> {
  const rows = await db
    .select(conflictColumns)
    .from(conflictFlags)
    .innerJoin(leftSource, eq(leftSource.id, conflictFlags.leftSourceId))
    .innerJoin(rightSource, eq(rightSource.id, conflictFlags.rightSourceId))
    .where(
      sourceIds
        ? or(inArray(conflictFlags.leftSourceId, sourceIds), inArray(conflictFlags.rightSourceId, sourceIds))
        : undefined,
    )
    .orderBy(desc(conflictFlags.createdAt));
  return (await withReviews(rows, statuses)).slice(0, limit);
}

/**
 * Contradictions touching any of the given chunks (used to warn inside answers).
 * Dismissed ones ("not a real conflict") are left out.
 */
export async function listConflictsForChunks(chunkIds: string[], limit = 20): Promise<ConflictItem[]> {
  if (chunkIds.length === 0) return [];
  const rows = await db
    .select(conflictColumns)
    .from(conflictFlags)
    .innerJoin(leftSource, eq(leftSource.id, conflictFlags.leftSourceId))
    .innerJoin(rightSource, eq(rightSource.id, conflictFlags.rightSourceId))
    .where(or(inArray(conflictFlags.leftChunkId, chunkIds), inArray(conflictFlags.rightChunkId, chunkIds)))
    .limit(limit * 3);
  return (await withReviews(rows, DEFAULT_STATUSES)).slice(0, limit);
}

export type ReviewInput = {
  kind: "conflict" | "duplicate";
  key: string;
  leftSourceId: string;
  rightSourceId: string;
  status: Review["status"];
  correctSourceId?: string | null;
  note?: string | null;
  reviewedBy: string;
};

export async function saveReview(input: ReviewInput) {
  const values = {
    kind: input.kind,
    key: input.key,
    leftSourceId: input.leftSourceId,
    rightSourceId: input.rightSourceId,
    status: input.status,
    correctSourceId: input.correctSourceId ?? null,
    note: input.note?.trim() || null,
    reviewedBy: input.reviewedBy,
    reviewedAt: new Date(),
  };
  await db
    .insert(qualityReviews)
    .values(values)
    .onConflictDoUpdate({ target: qualityReviews.key, set: values });
  await closeReports(input.key);
}

/** Back to "open". */
export async function clearReview(key: string) {
  await db.delete(qualityReviews).where(eq(qualityReviews.key, key));
}

export type Report = {
  id: string;
  key: string;
  reporterId: string;
  reporterName: string | null;
  message: string | null;
  createdAt: string;
};

/** An employee's "this warning is wrong" (one per person per item; resending updates it). */
export async function saveReport(input: {
  kind: "conflict" | "duplicate";
  key: string;
  leftSourceId: string;
  rightSourceId: string;
  reportedBy: string;
  message?: string | null;
}) {
  const values = {
    kind: input.kind,
    key: input.key,
    leftSourceId: input.leftSourceId,
    rightSourceId: input.rightSourceId,
    reportedBy: input.reportedBy,
    message: input.message?.trim() || null,
    status: "open" as const,
    createdAt: new Date(),
  };
  await db
    .insert(qualityReports)
    .values(values)
    .onConflictDoUpdate({ target: [qualityReports.key, qualityReports.reportedBy], set: values });
}

/** Open reports for the given items, grouped by key. */
export async function openReports(keys: string[]) {
  const map = new Map<string, Report[]>();
  if (keys.length === 0) return map;
  const rows = await db.execute(sql`
    SELECT r.id, r.key, r.reported_by, r.message, r.created_at, u.name AS reporter_name
    FROM quality_reports r LEFT JOIN users u ON u.id = r.reported_by
    WHERE r.status = 'open' AND r.key IN (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})
    ORDER BY r.created_at DESC`);
  for (const r of rows as unknown as Array<Record<string, unknown>>) {
    const key = String(r.key);
    map.set(key, [
      ...(map.get(key) ?? []),
      {
        id: String(r.id),
        key,
        reporterId: String(r.reported_by),
        reporterName: (r.reporter_name as string | null) ?? null,
        message: (r.message as string | null) ?? null,
        createdAt: new Date(r.created_at as string).toISOString(),
      },
    ]);
  }
  return map;
}

/** A reviewer decided: the reports on that item are answered. */
async function closeReports(key: string) {
  await db.update(qualityReports).set({ status: "closed" }).where(eq(qualityReports.key, key));
}

export type QualityGraph = {
  nodes: Array<{
    id: string;
    title: string;
    departmentId: string | null;
    departmentName: string | null;
    conflicts: number;
    duplicates: number;
  }>;
  edges: Array<{
    id: string;
    kind: "conflict" | "duplicate";
    source: string;
    target: string;
    count: number;
    open: number;
  }>;
};

/** Documents as nodes, conflicts / duplicate pairs between them as edges. */
export async function buildQualityGraph(conflicts: ConflictItem[], duplicates: DuplicatePair[]): Promise<QualityGraph> {
  const edgeMap = new Map<string, QualityGraph["edges"][number]>();
  const tally = new Map<string, { conflicts: number; duplicates: number }>();
  const bump = (id: string, field: "conflicts" | "duplicates") => {
    const t = tally.get(id) ?? { conflicts: 0, duplicates: 0 };
    t[field] += 1;
    tally.set(id, t);
  };
  const addEdge = (kind: "conflict" | "duplicate", a: string, b: string, open: boolean) => {
    const [source, target] = [a, b].sort();
    const id = `${kind}|${source}|${target}`;
    const edge = edgeMap.get(id) ?? { id, kind, source, target, count: 0, open: 0 };
    edge.count += 1;
    if (open) edge.open += 1;
    edgeMap.set(id, edge);
  };
  for (const c of conflicts) {
    bump(c.leftSourceId, "conflicts");
    if (c.rightSourceId !== c.leftSourceId) bump(c.rightSourceId, "conflicts");
    if (c.leftSourceId !== c.rightSourceId) addEdge("conflict", c.leftSourceId, c.rightSourceId, c.status === "open");
  }
  for (const d of duplicates) {
    bump(d.leftSourceId, "duplicates");
    bump(d.rightSourceId, "duplicates");
    addEdge("duplicate", d.leftSourceId, d.rightSourceId, d.status === "open");
  }
  const ids = [...tally.keys()];
  const rows = ids.length
    ? await db
        .select({ id: sources.id, title: sources.title, departmentId: sources.departmentId, departmentName: departments.name })
        .from(sources)
        .leftJoin(departments, eq(departments.id, sources.departmentId))
        .where(inArray(sources.id, ids))
    : [];
  return {
    nodes: rows.map((r) => ({ ...r, ...(tally.get(r.id) ?? { conflicts: 0, duplicates: 0 }) })),
    edges: [...edgeMap.values()],
  };
}

/** Chunk pairs behind one duplicate document pair, for side-by-side review. */
export async function duplicateChunkPairs(a: string, b: string, limit = 20) {
  const rows = await db.execute(sql`
    SELECT d.similarity, l.id AS left_chunk_id, l.source_id AS left_source_id, l.content AS left_content,
           r.id AS right_chunk_id, r.source_id AS right_source_id, r.content AS right_content
    FROM duplicate_flags d
    JOIN document_chunks l ON l.id = d.left_chunk_id
    JOIN document_chunks r ON r.id = d.right_chunk_id
    WHERE (d.left_source_id = ${a} AND d.right_source_id = ${b})
       OR (d.left_source_id = ${b} AND d.right_source_id = ${a})
    ORDER BY d.similarity DESC
    LIMIT ${limit}`);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    // Present every pair with document `a` on the left.
    const flip = r.left_source_id !== a;
    return {
      similarity: Number(r.similarity),
      left: { chunkId: String(flip ? r.right_chunk_id : r.left_chunk_id), content: String(flip ? r.right_content : r.left_content) },
      right: { chunkId: String(flip ? r.left_chunk_id : r.right_chunk_id), content: String(flip ? r.left_content : r.right_content) },
    };
  });
}

/** Whether the conflict or pair touches only documents in `allowed`. */
export function within(allowed: Set<string>, item: { leftSourceId: string; rightSourceId: string }) {
  return allowed.has(item.leftSourceId) && allowed.has(item.rightSourceId);
}
