import { NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { canAccessSource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { documentChunks, processingLogs, sources } from "@/lib/db/schema";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!(await canAccessSource(session.user, id))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [source] = await db
    .select({
      status: sources.status,
      errorMessage: sources.errorMessage,
    })
    .from(sources)
    .where(eq(sources.id, id))
    .limit(1);
  if (!source) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const [latestLogs, chunks] = await Promise.all([
    db
      .select({ step: processingLogs.step })
      .from(processingLogs)
      .where(eq(processingLogs.sourceId, id))
      .orderBy(desc(processingLogs.createdAt))
      .limit(1),
    db
      .select({
        id: documentChunks.id,
        indexingStatus: documentChunks.metadata,
      })
      .from(documentChunks)
      .where(eq(documentChunks.sourceId, id)),
  ]);

  return NextResponse.json(
    {
      ...source,
      latestStep: latestLogs[0]?.step ?? null,
      chunks: chunks.map((chunk) => ({
        id: chunk.id,
        indexingStatus: chunk.indexingStatus.indexingStatus,
      })),
    },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}
