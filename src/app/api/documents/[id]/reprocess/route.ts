import { NextResponse } from "next/server";
import { and, eq, notInArray } from "drizzle-orm";
import { auth } from "@/auth";
import { canModifySource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { sources } from "@/lib/db/schema";
import { enqueueDocumentJob } from "@/lib/queue/queues";

/** Run the whole pipeline again (e.g. after switching AI provider). Manual chunk edits are kept. */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  const { id } = await context.params;
  if (!(await canModifySource(session.user, id))) {
    return NextResponse.json(
      { error: "Chỉ quản trị viên hoặc người tải lên được xử lý lại tài liệu." },
      { status: 403 },
    );
  }

  // Atomic claim: a document already waiting or running is not queued twice.
  const [claimed] = await db
    .update(sources)
    .set({ status: "queued", errorMessage: null })
    .where(and(eq(sources.id, id), notInArray(sources.status, ["queued", "processing"])))
    .returning({ id: sources.id });
  if (!claimed) {
    return NextResponse.json({ error: "Tài liệu đang được xử lý." }, { status: 409 });
  }

  await enqueueDocumentJob(id);
  return NextResponse.json({ status: "queued" }, { status: 202 });
}
