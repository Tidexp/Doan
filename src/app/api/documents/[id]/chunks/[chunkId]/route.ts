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
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id, chunkId } = await context.params;
  if (!(await canModifySource(session.user, id))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [source] = await db
    .select({ status: sources.status })
    .from(sources)
    .where(eq(sources.id, id))
    .limit(1);
  if (!source) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }
  if (source.status !== "completed") {
    return NextResponse.json(
      { error: "Wait until document processing is complete before editing chunks." },
      { status: 409 },
    );
  }

  const parsed = updateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid chunk update", details: parsed.error.flatten() },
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
    return NextResponse.json({ error: "Chunk not found" }, { status: 404 });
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
          "The document started processing while you were editing. Reopen it after processing finishes and save your changes again.",
      },
      { status: 409 },
    );
  }

  let warning: string | undefined;
  if (contentChanged && hasGemini()) {
    try {
      await enqueueChunkIndexJob(id, chunkId);
      warning =
        "Nội dung đã được lưu, nhưng chưa sẵn sàng đầy đủ cho chat và tìm kiếm. Hệ thống đang cập nhật chỉ mục nền; vui lòng chờ trước khi dựa vào kết quả liên quan đến đoạn này.";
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
        "Nội dung đã được lưu nhưng không thể lên lịch cập nhật chỉ mục. Chat và tìm kiếm có thể tiếp tục dùng chỉ mục cũ.";
    }
  } else if (contentChanged) {
    warning =
      "Nội dung đã được lưu nhưng chưa thể cập nhật chỉ mục vì Gemini chưa được cấu hình. Chat và tìm kiếm có thể không phản ánh thay đổi này.";
  }

  return NextResponse.json({
    chunk: updatedChunk,
    warning,
  });
}
