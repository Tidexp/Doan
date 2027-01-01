import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { qualityAccess } from "@/lib/auth/quality-access";
import { db } from "@/lib/db";
import { sources } from "@/lib/db/schema";
import { factsForTopic } from "@/lib/graph/queries";

/** Knowledge-graph view of one conflict: every document's value for that subject + attribute. */
export async function GET(request: Request) {
  const access = await qualityAccess();
  if (!access) return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const subject = params.get("subject")?.trim();
  const attribute = params.get("attribute")?.trim();
  if (!subject || !attribute) return NextResponse.json({ error: "Thiếu chủ thể hoặc thuộc tính." }, { status: 400 });

  let facts;
  try {
    facts = await factsForTopic(subject, attribute);
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return NextResponse.json({ error: `Không truy vấn được đồ thị tri thức: ${reason}` }, { status: 503 });
  }
  facts = facts.filter((f) => !access.allowed || access.allowed.has(f.sourceId));
  const ids = [...new Set(facts.map((f) => f.sourceId))];
  const titles = ids.length
    ? new Map((await db.select({ id: sources.id, title: sources.title }).from(sources).where(inArray(sources.id, ids))).map((r) => [r.id, r.title]))
    : new Map<string, string>();

  return NextResponse.json({
    subject,
    attribute,
    facts: facts
      .filter((f) => titles.has(f.sourceId))
      .map((f) => ({ ...f, title: titles.get(f.sourceId)! })),
  });
}
