import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import fs from "node:fs/promises";
import { auth } from "@/auth";
import {
  canAccessSource,
  canModifySource,
  listAccessibleSourceIds,
} from "@/lib/auth/permissions";
import { listConflicts, listDuplicatePairs, openReports } from "@/lib/quality";
import { db } from "@/lib/db";
import { documentChunks, processingLogs, sources } from "@/lib/db/schema";
import { deleteGraphBySourceId } from "@/lib/graph/queries";
import { hasNeo4j } from "@/lib/env";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  const allowed = await canAccessSource(session.user, id);
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [source] = await db.select().from(sources).where(eq(sources.id, id)).limit(1);
  if (!source) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const chunks = await db
    .select({
      id: documentChunks.id,
      content: documentChunks.content,
      metadata: documentChunks.metadata,
    })
    .from(documentChunks)
    .where(eq(documentChunks.sourceId, id));

  const logs = await db
    .select()
    .from(processingLogs)
    .where(eq(processingLogs.sourceId, id))
    .orderBy(desc(processingLogs.createdAt));

  // Only show findings whose other document the viewer may read too.
  const [accessible, conflicts, duplicates] = await Promise.all([
    listAccessibleSourceIds(session.user).then((ids) => new Set(ids)),
    listConflicts([id]),
    listDuplicatePairs([id]),
  ]);
  const visible = (left: string, right: string) => accessible.has(left) && accessible.has(right);
  const shownConflicts = conflicts.filter((c) => visible(c.leftSourceId, c.rightSourceId));
  const shownDuplicates = duplicates.filter((d) => visible(d.leftSourceId, d.rightSourceId));
  // Which warnings this user already reported as wrong (open reports).
  const reports = await openReports([...shownConflicts, ...shownDuplicates].map((i) => i.key));
  const myReports = [...reports.entries()]
    .filter(([, list]) => list.some((r) => r.reporterId === session.user.id))
    .map(([key]) => key);

  return NextResponse.json(
    {
      source,
      chunks,
      logs,
      conflicts: shownConflicts,
      duplicates: shownDuplicates,
      myReports,
      // Admins and managers decide in Quản trị › Chất lượng dữ liệu; others report.
      canReview: session.user.role === "admin" || session.user.role === "manager",
      canEdit: await canModifySource(session.user, id),
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;

  // Check if user can modify this document (admin or uploader only)
  const allowed = await canModifySource(session.user, id);
  if (!allowed) {
    return NextResponse.json(
      { error: "Forbidden: Only admins and document uploaders can delete documents" },
      { status: 403 }
    );
  }

  // Get source before deleting
  const [source] = await db.select().from(sources).where(eq(sources.id, id)).limit(1);
  if (!source) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    // Delete from database (cascades to chunks, logs via schema)
    await db.delete(sources).where(eq(sources.id, id));

    // Best effort: an unreachable Neo4j must not block deletion; orphaned graph
    // nodes are filtered out at query time by the allowed source ids.
    if (hasNeo4j()) {
      await deleteGraphBySourceId(id).catch((graphError: unknown) =>
        console.warn(`Could not delete graph for ${id}:`, graphError instanceof Error ? graphError.message : graphError),
      );
    }

    // Delete physical file
    try {
      await fs.unlink(source.fileUrl);
    } catch (fileError) {
      // File might already be deleted or not exist, continue anyway
      console.warn(`Could not delete file ${source.fileUrl}:`, fileError);
    }

    return NextResponse.json({
      success: true,
      message: "Document deleted successfully"
    });
  } catch (error) {
    console.error("Delete error:", error);
    return NextResponse.json(
      { error: "Failed to delete document" },
      { status: 500 }
    );
  }
}
