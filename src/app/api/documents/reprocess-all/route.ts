import { NextResponse } from "next/server";
import { and, inArray, notInArray } from "drizzle-orm";
import { auth } from "@/auth";
import { listStaleSourceIds } from "@/lib/ai-status";
import { db } from "@/lib/db";
import { sources } from "@/lib/db/schema";
import { enqueueDocumentJob } from "@/lib/queue/queues";

/** Admin: queue every document (scope "all") or only those embedded with another model ("stale"). */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "admin") {
    return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  }
  const body = (await request.json().catch(() => ({}))) as { scope?: string };
  const busy = notInArray(sources.status, ["queued", "processing"]);
  let where = busy;
  if (body.scope !== "all") {
    const stale = await listStaleSourceIds();
    if (stale.length === 0) return NextResponse.json({ queued: 0 });
    where = and(busy, inArray(sources.id, stale))!;
  }

  const claimed = await db
    .update(sources)
    .set({ status: "queued", errorMessage: null })
    .where(where)
    .returning({ id: sources.id });
  for (const { id } of claimed) await enqueueDocumentJob(id);
  return NextResponse.json({ queued: claimed.length });
}
