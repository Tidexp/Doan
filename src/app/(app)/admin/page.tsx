import { eq } from "drizzle-orm";
import { getAiStatus } from "@/lib/ai-status";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { departments, users } from "@/lib/db/schema";
import { listConflicts, listDuplicatePairs } from "@/lib/quality";
import AdminClient from "./admin-client";

export default async function AdminPage() {
  const session = await requireSession();
  if (session.user.role === "manager") redirect("/admin/quality");
  if (session.user.role !== "admin") redirect("/documents");

  const [userRows, departmentRows, duplicateRows, conflictRows, ai] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        active: users.active,
        approvalStatus: users.approvalStatus,
        departmentId: users.departmentId,
        departmentName: departments.name,
      })
      .from(users)
      .leftJoin(departments, eq(departments.id, users.departmentId)),
    db.select().from(departments),
    listDuplicatePairs(),
    listConflicts(),
    getAiStatus(),
  ]);

  return (
    <AdminClient
      ai={ai}
      initialData={{
        users: userRows,
        departments: departmentRows,
        duplicates: duplicateRows,
        conflicts: conflictRows.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
      }}
    />
  );
}
