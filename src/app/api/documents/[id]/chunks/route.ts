import { NextResponse } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { canAccessSource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";

// GET /api/documents/:id/chunks           -> outline of all chunks (index + heading)
// GET /api/documents/:id/chunks?index=N   -> full content of chunk N
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Không tìm thấy văn bản này." }, { status: 400 });
  }
  if (!(await canAccessSource(session.user, id))) {
    return NextResponse.json({ error: "Không tìm thấy văn bản này." }, { status: 404 });
  }

  const [source] = await db
    .select({ title: sources.title })
    .from(sources)
    .where(eq(sources.id, id))
    .limit(1);
  if (!source) {
    return NextResponse.json({ error: "Không tìm thấy văn bản này." }, { status: 404 });
  }

  const rows = await db
    .select({
      id: documentChunks.id,
      metadata: documentChunks.metadata,
      content: documentChunks.content,
    })
    .from(documentChunks)
    .where(eq(documentChunks.sourceId, id))
    .orderBy(asc(sql`(${documentChunks.metadata}->>'chunkIndex')::int`));

  const indexParam = new URL(request.url).searchParams.get("index");
  if (indexParam === null) {
    return NextResponse.json({
      title: source.title,
      chunks: rows.map((row, position) => ({
        chunkId: row.id,
        chunkIndex: row.metadata.chunkIndex ?? position,
        heading: row.metadata.heading ?? null,
        pageStart: row.metadata.pageStart ?? null,
        preview: row.content.slice(0, 120),
      })),
    });
  }

  const index = Number(indexParam);
  const row = rows.find(
    (item, position) => (item.metadata.chunkIndex ?? position) === index,
  );
  if (!Number.isInteger(index) || !row) {
    return NextResponse.json({ error: "Không tìm thấy mục này." }, { status: 404 });
  }

  return NextResponse.json({
    chunk: {
      chunkId: row.id,
      sourceId: id,
      title: source.title,
      heading: row.metadata.heading ?? null,
      chunkIndex: index,
      content: row.content,
      pageStart: row.metadata.pageStart ?? null,
      pageEnd: row.metadata.pageEnd ?? null,
      totalChunks: rows.length,
    },
  });
}
