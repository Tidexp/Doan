import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { conversations, messages } from "@/lib/db/schema";

const conversationUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    isPinned: z.boolean().optional(),
  })
  .refine(
    (update) => update.title !== undefined || update.isPinned !== undefined,
  );

async function getOwnedConversationId(id: string, userId: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const [conversation] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .limit(1);
  return conversation?.id ?? null;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  const { id } = await context.params;
  if (!(await getOwnedConversationId(id, session.user.id))) {
    return NextResponse.json(
      { error: "Không tìm thấy cuộc trò chuyện này." },
      { status: 404 },
    );
  }
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(asc(messages.createdAt));
  return NextResponse.json({ messages: rows });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  const { id } = await context.params;
  if (!(await getOwnedConversationId(id, session.user.id))) {
    return NextResponse.json(
      { error: "Không tìm thấy cuộc trò chuyện này." },
      { status: 404 },
    );
  }
  const parsed = conversationUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Tên mới không hợp lệ." },
      { status: 400 },
    );
  }
  const [conversation] = await db
    .update(conversations)
    .set(parsed.data)
    .where(
      and(eq(conversations.id, id), eq(conversations.userId, session.user.id)),
    )
    .returning();
  return NextResponse.json({ conversation });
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
  if (!(await getOwnedConversationId(id, session.user.id))) {
    return NextResponse.json(
      { error: "Không tìm thấy cuộc trò chuyện này." },
      { status: 404 },
    );
  }
  await db
    .delete(conversations)
    .where(
      and(eq(conversations.id, id), eq(conversations.userId, session.user.id)),
    );
  return NextResponse.json({ success: true });
}
