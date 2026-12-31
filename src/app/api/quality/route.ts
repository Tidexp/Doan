import { NextResponse } from "next/server";
import { qualityAccess } from "@/lib/auth/quality-access";
import { buildQualityGraph, listConflicts, listDuplicatePairs, openReports, type ReviewStatus } from "@/lib/quality";

const ALL: ReviewStatus[] = ["open", "resolved", "dismissed"];

/** Conflicts, duplicate pairs and the document graph between them. ?status=open|resolved|dismissed|all */
export async function GET(request: Request) {
  const access = await qualityAccess();
  if (!access) return NextResponse.json({ error: "Bạn không có quyền làm việc này." }, { status: 403 });

  // Counts per status are always for everything visible; the lists follow the filter.
  const [conflicts, duplicates] = await Promise.all([
    listConflicts(access.allowed ? [...access.allowed] : undefined, 500, ALL),
    listDuplicatePairs(access.allowed ? [...access.allowed] : undefined, 500, ALL),
  ]);
  const visibleConflicts = conflicts.filter(access.canSee);
  const visibleDuplicates = duplicates.filter(access.canSee);

  const param = new URL(request.url).searchParams.get("status") ?? "open";
  const statuses: ReviewStatus[] = param === "all" ? ALL : ALL.includes(param as ReviewStatus) ? [param as ReviewStatus] : ["open"];
  const shownConflicts = visibleConflicts.filter((c) => statuses.includes(c.status));
  const shownDuplicates = visibleDuplicates.filter((d) => statuses.includes(d.status));

  // Employees' open reports, attached to each item.
  const reports = await openReports([...visibleConflicts, ...visibleDuplicates].map((i) => i.key));
  const reported = new Set(reports.keys());

  const count = (items: Array<{ status: ReviewStatus }>) =>
    Object.fromEntries(ALL.map((s) => [s, items.filter((i) => i.status === s).length]));

  return NextResponse.json(
    {
      role: access.user.role,
      counts: {
        conflicts: count(visibleConflicts),
        duplicates: count(visibleDuplicates),
        reported: [...visibleConflicts, ...visibleDuplicates].filter((i) => reported.has(i.key)).length,
      },
      conflicts: shownConflicts.map((c) => ({ ...c, reports: reports.get(c.key) ?? [] })),
      duplicates: shownDuplicates.map((d) => ({ ...d, reports: reports.get(d.key) ?? [] })),
      graph: await buildQualityGraph(shownConflicts, shownDuplicates),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
