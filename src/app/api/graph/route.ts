import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { canAccessSource, listAccessibleSourceIds } from "@/lib/auth/permissions";
import { communitiesView, documentsView, documentView, entitiesView } from "@/lib/graph/explore";

/**
 * Knowledge-graph views for the "Đồ thị tri thức" page, limited to the
 * documents the viewer may read.
 *   ?view=communities&depth=0|1|2
 *   ?view=entities[&community=C3]
 *   ?view=documents
 *   ?view=document&id=<sourceId>
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const view = params.get("view") ?? "communities";
  const allowed = await listAccessibleSourceIds(session.user);
  try {
    if (view === "communities") {
      return NextResponse.json(await communitiesView(allowed, Math.max(0, Math.min(2, Number(params.get("depth") ?? 0)))));
    }
    if (view === "entities") {
      return NextResponse.json(await entitiesView(allowed, { community: params.get("community") ?? undefined }));
    }
    if (view === "documents") return NextResponse.json(await documentsView(allowed));
    if (view === "document") {
      const id = params.get("id") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(id) || !(await canAccessSource(session.user, id))) {
        return NextResponse.json({ error: "Không tìm thấy tài liệu." }, { status: 404 });
      }
      return NextResponse.json(await documentView(id));
    }
    return NextResponse.json({ error: "Góc nhìn không hợp lệ." }, { status: 400 });
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return NextResponse.json({ error: `Không truy vấn được đồ thị tri thức: ${reason}` }, { status: 503 });
  }
}
