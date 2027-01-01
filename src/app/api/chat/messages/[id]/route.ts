import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";

const feedbackSchema = z.object({
  feedback: z.union([z.literal(1), z.literal(-1), z.null()]),
});

// PATCH /api/chat/messages/:id  { feedback: 1 | -1 | null }
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Không tìm thấy câu trả lời này." }, { status: 400 });
  }
  const parsed = feedbackSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Đánh giá không hợp lệ." }, { status: 400 });
  }

  const [owned] = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        eq(messages.id, id),
        eq(messages.role, "assistant"),
        eq(conversations.userId, session.user.id),
      ),
    )
    .limit(1);
  if (!owned) {
    return NextResponse.json({ error: "Không tìm thấy câu trả lời này." }, { status: 404 });
  }

  await db
    .update(messages)
    .set({ feedback: parsed.data.feedback })
    .where(eq(messages.id, id));
  return NextResponse.json({ ok: true, feedback: parsed.data.feedback });
}
