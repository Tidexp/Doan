import { NextResponse } from "next/server";
import { and, eq, exists } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { canModifySource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";
import { enqueueChunkIndexJob } from "@/lib/queue/queues";
import { hasGemini } from "@/lib/env";
import { hashContent } from "@/lib/rag/chunk";
import { chunkPrefix, renameHeading } from "@/lib/rag/chunk-text";

const updateSchema = z.object({
  heading: z.string().trim().max(200),
  content: z
    .string()
    .min(1)
    .max(100_000)
    .refine((content) => content.trim().length > 0),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; chunkId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const { id, chunkId } = await context.params;
  if (!(await canModifySource(session.user, id))) {
    return NextResponse.json({ error: "Bạn không có quyền sửa văn bản này." }, { status: 403 });
  }

  const [source] = await db
    .select({ status: sources.status })
    .from(sources)
    .where(eq(sources.id, id))
    .limit(1);
  if (!source) {
    return NextResponse.json({ error: "Không tìm thấy văn bản này." }, { status: 404 });
  }
  if (source.status !== "completed") {
    return NextResponse.json(
      { error: "Văn bản đang được xử lý. Hãy sửa sau khi xử lý xong." },
      { status: 409 },
    );
  }

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Nội dung không được để trống, và tên mục dài tối đa 200 ký tự.", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const [chunk] = await db
    .select()
    .from(documentChunks)
    .where(
      and(eq(documentChunks.id, chunkId), eq(documentChunks.sourceId, id)),
    )
    .limit(1);
  if (!chunk) {
    return NextResponse.json({ error: "Không tìm thấy mục này." }, { status: 404 });
  }

  const headingPath = renameHeading(chunk.metadata, parsed.data.heading);
  const body = parsed.data.content.trim();
  // Keep the heading line in the stored text so search keeps the section context.
  const content = `${chunkPrefix({ headingPath })}${body}`;
  const contentChanged = content !== chunk.content;
  const metadata = {
    ...chunk.metadata,
    // Remember which generated chunk this edit replaces, so re-processing the
    // document restores the edit onto the same content (not just the same index).
    originalHash:
      chunk.metadata.originalHash ??
      (chunk.metadata.manuallyEdited ? undefined : chunk.metadata.contentHash ?? hashContent(chunk.content)),
    contentHash: hashContent(content),
    heading: headingPath[headingPath.length - 1],
    headingPath: headingPath.length ? headingPath : undefined,
    tokenCount: Math.ceil(content.length / 4),
    manuallyEdited: true,
    ...(contentChanged
      ? { indexingStatus: hasGemini() ? ("pending" as const) : ("unavailable" as const) }
      : {}),
  };

  let [updatedChunk] = await db
    .update(documentChunks)
    .set({ content, metadata, ...(contentChanged ? { embedding: null } : {}) })
    .where(
      and(
        eq(documentChunks.id, chunkId),
        eq(documentChunks.sourceId, id),
        exists(
          db
            .select({ id: sources.id })
            .from(sources)
            .where(
              and(eq(sources.id, id), eq(sources.status, "completed")),
            ),
        ),
      ),
    )
    .returning({
      id: documentChunks.id,
      content: documentChunks.content,
      metadata: documentChunks.metadata,
    });

  if (!updatedChunk) {
    return NextResponse.json(
      {
        error:
          "Văn bản được xử lý lại trong lúc bạn sửa nên chưa lưu. Hãy mở lại khi xử lý xong rồi lưu lần nữa.",
      },
      { status: 409 },
    );
  }

  let warning: string | undefined;
  if (contentChanged && hasGemini()) {
    try {
      await enqueueChunkIndexJob(id, chunkId);
      warning =
        "Hệ thống đang cập nhật phần tìm kiếm. Trong lúc chờ, hỏi đáp có thể bỏ sót mục này.";
    } catch (error) {
      console.error("Could not queue chunk indexing:", error);
      const failedMetadata = { ...metadata, indexingStatus: "failed" as const };
      [updatedChunk] = await db
        .update(documentChunks)
        .set({ metadata: failedMetadata })
        .where(
          and(
            eq(documentChunks.id, chunkId),
            eq(documentChunks.sourceId, id),
          ),
        )
        .returning({
          id: documentChunks.id,
          content: documentChunks.content,
          metadata: documentChunks.metadata,
        });
      warning =
        "Chưa cập nhật được phần tìm kiếm nên hỏi đáp có thể bỏ sót mục này. Hãy bấm Xử lý lại sau ít phút.";
    }
  } else if (contentChanged) {
    warning =
      "Hệ thống chưa nối với mô hình AI nên hỏi đáp có thể bỏ sót mục này.";
  }

  return NextResponse.json({
    chunk: updatedChunk,
    warning,
  });
}
