import { requireSession } from "@/lib/auth/guards";
import { departmentColours } from "@/lib/departments";
import { AppShell } from "@/components/app-shell";

export default async function AppGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [session, colours] = await Promise.all([requireSession(), departmentColours()]);
  return (
    <AppShell
      role={session.user.role}
      name={session.user.name ?? session.user.email ?? "User"}
      colours={colours}
    >
      {children}
    </AppShell>
  );
}
