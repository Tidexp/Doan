import { redirect } from "next/navigation";
import { getAiStatus } from "@/lib/ai-status";
import { requireSession } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { departments, users } from "@/lib/db/schema";
import AdminClient from "./admin-client";

export const metadata = { title: "Quản trị" };

/** Lists of people go by given name, which comes last in Vietnamese. */
const givenName = (name: string) => name.trim().split(/\s+/).at(-1) ?? "";

export default async function AdminPage() {
  const session = await requireSession();
  if (session.user.role === "manager") redirect("/admin/quality");
  if (session.user.role !== "admin") redirect("/documents");

  const [userRows, departmentRows, ai] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        role: users.role,
        active: users.active,
        approvalStatus: users.approvalStatus,
        departmentId: users.departmentId,
      })
      .from(users),
    db.select({ id: departments.id, name: departments.name }).from(departments),
    getAiStatus(),
  ]);

  return (
    <AdminClient
      ai={ai}
      users={userRows.sort((a, b) => givenName(a.name).localeCompare(givenName(b.name), "vi") || a.name.localeCompare(b.name, "vi"))}
      departments={departmentRows.sort((a, b) => a.name.localeCompare(b.name, "vi"))}
    />
  );
}
