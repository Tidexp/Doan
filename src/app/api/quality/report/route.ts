import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { qualityReports } from "@/lib/db/schema";
import { conflictKey, duplicateKey, listConflicts, listDuplicatePairs, saveReport } from "@/lib/quality";

const body = z.object({
  kind: z.enum(["conflict", "duplicate"]),
  key: z.string().min(1),
  message: z.string().max(1000).nullish(),
});

/**
 * Any signed-in member (not guests) can report that a warning on documents
 * they can read is wrong. The report goes to the reviewers; it decides nothing.
 */
export async function POST(request: Request) {
  const session = await auth();
  const user = session?.user;
  if (!user?.id) return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  if (user.role === "guest") {
    return NextResponse.json({ error: "Tài khoản khách không gửi được báo cáo." }, { status: 403 });
  }
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Yêu cầu không hợp lệ." }, { status: 400 });
  const input = parsed.data;

  const allowed = user.role === "admin" ? undefined : await listAccessibleSourceIds(user);
  const visible = (i: { leftSourceId: string; rightSourceId: string }) =>
    !allowed || (allowed.includes(i.leftSourceId) && allowed.includes(i.rightSourceId));
  const item =
    input.kind === "conflict"
      ? (await listConflicts(allowed, 1000)).find((c) => conflictKey(c) === input.key)
      : (await listDuplicatePairs(allowed, 1000)).find((d) => duplicateKey(d.leftSourceId, d.rightSourceId) === input.key);
  if (!item || !visible(item)) return NextResponse.json({ error: "Không tìm thấy cảnh báo này." }, { status: 404 });

  await saveReport({
    kind: input.kind,
    key: input.key,
    leftSourceId: item.leftSourceId,
    rightSourceId: item.rightSourceId,
    reportedBy: user.id,
    message: input.message,
  });
  return NextResponse.json({ ok: true });
}

/** Withdraw one's own report. ?key=... */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  const key = new URL(request.url).searchParams.get("key");
  if (!key) return NextResponse.json({ error: "Thiếu mã cảnh báo." }, { status: 400 });
  await db
    .delete(qualityReports)
    .where(and(eq(qualityReports.key, key), eq(qualityReports.reportedBy, session.user.id)));
  return NextResponse.json({ ok: true });
}
