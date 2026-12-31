import { NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { graphBuilds } from "@/lib/db/schema";
import { getDocumentQueue } from "@/lib/queue/queues";

/** Latest GraphRAG build (any signed-in user: shows when the communities were made). */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  const [build] = await db
    .select({ status: graphBuilds.status, startedAt: graphBuilds.startedAt, finishedAt: graphBuilds.finishedAt, stats: graphBuilds.stats, error: graphBuilds.error })
    .from(graphBuilds)
    .orderBy(desc(graphBuilds.startedAt))
    .limit(1);
  // A run left "running" for over an hour died with its worker.
  const stale = build?.status === "running" && Date.now() - new Date(build.startedAt).getTime() > 3_600_000;
  // The reason names servers and settings: for administrators only.
  const error = session.user.role !== "admin" ? null : stale ? "Bị gián đoạn" : (build?.error ?? null);
  return NextResponse.json({ build: build ? { ...build, status: stale ? "failed" : build.status, error } : null });
}

/** Admins: queue a rebuild of communities and reports for the worker. */
export async function POST() {
  const session = await auth();
  if (session?.user?.role !== "admin") return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  const [last] = await db.select({ status: graphBuilds.status, startedAt: graphBuilds.startedAt }).from(graphBuilds).orderBy(desc(graphBuilds.startedAt)).limit(1);
  if (last?.status === "running" && Date.now() - new Date(last.startedAt).getTime() < 3_600_000) {
    return NextResponse.json({ error: "Đang có một lần xây dựng chạy." }, { status: 409 });
  }
  await getDocumentQueue().add("graph-build", {}, { jobId: `graph-build-${Date.now()}`, attempts: 1, removeOnComplete: 20, removeOnFail: 20 });
  return NextResponse.json({ ok: true }, { status: 202 });
}
