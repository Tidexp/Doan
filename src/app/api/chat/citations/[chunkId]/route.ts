import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { canAccessSource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { documentChunks, sources } from "@/lib/db/schema";

export async function GET(
  _request: Request,
  context: { params: Promise<{ chunkId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { chunkId } = await context.params;
  if (!z.string().uuid().safeParse(chunkId).success) {
    return NextResponse.json({ error: "Invalid chunk ID" }, { status: 400 });
  }

  const [chunk] = await db
    .select({
      chunkId: documentChunks.id,
      sourceId: sources.id,
      title: sources.title,
      metadata: documentChunks.metadata,
      content: documentChunks.content,
    })
    .from(documentChunks)
    .innerJoin(sources, eq(sources.id, documentChunks.sourceId))
    .where(eq(documentChunks.id, chunkId))
    .limit(1);

  if (!chunk || !(await canAccessSource(session.user, chunk.sourceId))) {
    return NextResponse.json(
      { error: "Context not found or unavailable" },
      { status: 404 },
    );
  }

  return NextResponse.json({
    context: {
      chunkId: chunk.chunkId,
      title: chunk.title,
      heading: chunk.metadata.heading ?? null,
      chunkIndex: chunk.metadata.chunkIndex,
      pageStart: chunk.metadata.pageStart ?? null,
      pageEnd: chunk.metadata.pageEnd ?? null,
      content: chunk.content,
    },
  });
}
