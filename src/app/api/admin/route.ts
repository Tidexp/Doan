import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { listConflicts, listDuplicatePairs } from "@/lib/quality";
import {
  departments,
  processingLogs,
  sources,
  users,
} from "@/lib/db/schema";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "admin") {
    return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  }

  const [userRows, deptRows, logs, dups, conflicts, sourceRows] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        active: users.active,
        approvalStatus: users.approvalStatus,
        departmentId: users.departmentId,
        departmentName: departments.name,
      })
      .from(users)
      .leftJoin(departments, eq(departments.id, users.departmentId)),
    db.select().from(departments),
    db
      .select()
      .from(processingLogs)
      .orderBy(desc(processingLogs.createdAt))
      .limit(50),
    listDuplicatePairs(),
    listConflicts(),
    db
      .select({
        id: sources.id,
        title: sources.title,
        status: sources.status,
        chunkCount: sources.chunkCount,
        pageCount: sources.pageCount,
      })
      .from(sources),
  ]);

  return NextResponse.json({
    users: userRows,
    departments: deptRows,
    logs,
    duplicates: dups,
    conflicts,
    sources: sourceRows,
  });
}
