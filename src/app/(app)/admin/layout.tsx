import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/guards";

/**
 * Admins get every admin page; managers only the data-quality page (each page
 * checks its own role too and renders the admin tabs inside its own padding).
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireSession();
  const role = session.user.role;
  if (role !== "admin" && role !== "manager") redirect("/documents");
  return children;
}
