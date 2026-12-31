import { NextResponse } from "next/server";
import { qualityAccess } from "@/lib/auth/quality-access";
import { duplicateChunkPairs } from "@/lib/quality";

/** The near-duplicate chunk pairs behind one document pair. ?left=<id>&right=<id> */
export async function GET(request: Request) {
  const access = await qualityAccess();
  if (!access) return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const left = params.get("left") ?? "";
  const right = params.get("right") ?? "";
  const uuid = /^[0-9a-f-]{36}$/i;
  if (!uuid.test(left) || !uuid.test(right)) {
    return NextResponse.json({ error: "Thiếu mã tài liệu." }, { status: 400 });
  }
  if (!access.canSee({ leftSourceId: left, rightSourceId: right })) {
    return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  }
  return NextResponse.json({ pairs: await duplicateChunkPairs(left, right) });
}
