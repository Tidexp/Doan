import { NextResponse } from "next/server";
import { and, asc, inArray } from "drizzle-orm";
import { auth } from "@/auth";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { sources } from "@/lib/db/schema";
import { SEARCHABLE_STATUSES } from "@/lib/rag/retrieve";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const accessibleSourceIds = await listAccessibleSourceIds(session.user);
  if (accessibleSourceIds.length === 0) {
    return NextResponse.json({ sources: [] });
  }

  const rows = await db
    .select({ id: sources.id, title: sources.title, departmentId: sources.departmentId })
    .from(sources)
    .where(
      and(
        inArray(sources.status, [...SEARCHABLE_STATUSES]),
        inArray(sources.id, accessibleSourceIds),
      ),
    )
    .orderBy(asc(sources.title));

  return NextResponse.json({ sources: rows });
}
