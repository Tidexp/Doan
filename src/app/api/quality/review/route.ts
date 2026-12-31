import { NextResponse } from "next/server";
import { z } from "zod";
import { qualityAccess } from "@/lib/auth/quality-access";
import { clearReview, conflictKey, duplicateKey, listConflicts, listDuplicatePairs, saveReview } from "@/lib/quality";

const body = z.object({
  kind: z.enum(["conflict", "duplicate"]),
  key: z.string().min(1),
  /** resolve = handled (optionally naming the correct document); dismiss = not a real issue; reopen = undo. */
  action: z.enum(["resolve", "dismiss", "reopen"]),
  correctSourceId: z.string().uuid().nullish(),
  note: z.string().max(1000).nullish(),
});

export async function POST(request: Request) {
  const access = await qualityAccess();
  if (!access) return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });

  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Yêu cầu không hợp lệ." }, { status: 400 });
  const input = parsed.data;

  // Look the item up again server-side: the key alone is not trusted for permissions.
  const scope = access.allowed ? [...access.allowed] : undefined;
  const all = ["open", "resolved", "dismissed"] as const;
  const item =
    input.kind === "conflict"
      ? (await listConflicts(scope, 1000, [...all])).find((c) => conflictKey(c) === input.key)
      : (await listDuplicatePairs(scope, 1000, [...all])).find(
          (d) => duplicateKey(d.leftSourceId, d.rightSourceId) === input.key,
        );
  if (!item) return NextResponse.json({ error: "Không tìm thấy mục cần xử lý." }, { status: 404 });
  if (!access.canSee(item)) return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });

  if (input.action === "reopen") {
    await clearReview(input.key);
    return NextResponse.json({ ok: true, status: "open" });
  }
  if (input.correctSourceId && ![item.leftSourceId, item.rightSourceId].includes(input.correctSourceId)) {
    return NextResponse.json({ error: "Tài liệu đúng phải là một trong hai tài liệu." }, { status: 400 });
  }
  const status = input.action === "resolve" ? "resolved" : "dismissed";
  await saveReview({
    kind: input.kind,
    key: input.key,
    leftSourceId: item.leftSourceId,
    rightSourceId: item.rightSourceId,
    status,
    correctSourceId: input.kind === "conflict" && status === "resolved" ? input.correctSourceId : null,
    note: input.note,
    reviewedBy: access.user.id,
  });
  return NextResponse.json({ ok: true, status });
}
