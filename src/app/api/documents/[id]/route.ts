import { NextResponse } from "next/server";
import { asc, desc, eq, sql } from "drizzle-orm";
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
import { graphReachable } from "@/lib/graph/client";
import { graphStates } from "@/lib/graph/document-state";
import { deleteGraphBySourceId } from "@/lib/graph/queries";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  const { id } = await context.params;
  const allowed = await canAccessSource(session.user, id);
  if (!allowed) {
    return NextResponse.json({ error: "Bạn không có quyền xem văn bản này." }, { status: 403 });
  }

  const [source] = await db.select().from(sources).where(eq(sources.id, id)).limit(1);
  if (!source) return NextResponse.json({ error: "Không tìm thấy văn bản này. Có thể văn bản đã bị xóa." }, { status: 404 });

  const chunks = await db
    .select({
      id: documentChunks.id,
      content: documentChunks.content,
      metadata: documentChunks.metadata,
    })
    .from(documentChunks)
    .where(eq(documentChunks.sourceId, id))
    .orderBy(asc(sql`(${documentChunks.metadata}->>'chunkIndex')::int`));

  // Without `detail`: error texts there name servers and settings.
  const logs = await db
    .select({
      id: processingLogs.id,
      step: processingLogs.step,
      durationMs: processingLogs.durationMs,
      ok: processingLogs.ok,
      createdAt: processingLogs.createdAt,
    })
    .from(processingLogs)
    .where(eq(processingLogs.sourceId, id))
    .orderBy(desc(processingLogs.createdAt));

  // Only show findings whose other document the viewer may read too.
  const [accessible, conflicts, duplicates, graph] = await Promise.all([
    listAccessibleSourceIds(session.user).then((ids) => new Set(ids)),
    listConflicts([id]),
    listDuplicatePairs([id]),
    graphStates([id]),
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
      graphState: graph.get(id) ?? null,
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
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const { id } = await context.params;

  // Check if user can modify this document (admin or uploader only)
  const allowed = await canModifySource(session.user, id);
  if (!allowed) {
    return NextResponse.json(
      { error: "Chỉ quản trị viên và người tải lên mới xóa được văn bản." },
      { status: 403 }
    );
  }

  // Get source before deleting
  const [source] = await db.select().from(sources).where(eq(sources.id, id)).limit(1);
  if (!source) {
    return NextResponse.json({ error: "Không tìm thấy văn bản này. Có thể văn bản đã bị xóa." }, { status: 404 });
  }

  try {
    // Delete from database (cascades to chunks, logs via schema)
    await db.delete(sources).where(eq(sources.id, id));

    // Best effort: an unreachable Neo4j must not block deletion. What stays in the
    // graph is hidden by the allowed source ids, and removed by the next graph build.
    if (graphReachable()) {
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
      { error: "Không xóa được văn bản. Hãy thử lại." },
      { status: 500 }
    );
  }
}
