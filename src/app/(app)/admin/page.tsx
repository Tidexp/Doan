import { eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { departments, users } from "@/lib/db/schema";
import { listConflicts, listDuplicatePairs } from "@/lib/quality";
import AdminClient from "./admin-client";

export default async function AdminPage() {
  await requireAdmin();

  const [userRows, departmentRows, duplicateRows, conflictRows] = await Promise.all([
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
  ]);

  return (
    <AdminClient
      initialData={{
        users: userRows,
        departments: departmentRows,
        duplicates: duplicateRows,
        conflicts: conflictRows.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
      }}
    />
  );
}
