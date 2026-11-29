import { auth } from "@/auth";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";

/**
 * Who may manage data quality: admins (every document) and managers (items whose
 * two documents they can both read: their department's and those shared with it).
 * Employees only see findings on the documents they open; they do not decide them.
 */
export async function qualityAccess() {
  const session = await auth();
  const user = session?.user;
  if (!user?.id || (user.role !== "admin" && user.role !== "manager")) return null;
  const allowed = user.role === "admin" ? null : new Set(await listAccessibleSourceIds(user));
  return {
    user,
    /** null = every document. */
    allowed,
    canSee: (item: { leftSourceId: string; rightSourceId: string }) =>
      !allowed || (allowed.has(item.leftSourceId) && allowed.has(item.rightSourceId)),
  };
}
