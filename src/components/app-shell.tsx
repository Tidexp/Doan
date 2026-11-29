"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { LogOut, LayoutDashboard, FileText, MessageSquare, Network, Shield, ShieldAlert, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "./theme-toggle";

const links = [
  { href: "/dashboard", label: "Tổng quan", icon: LayoutDashboard, roles: null },
  { href: "/documents", label: "Tài liệu", icon: FileText, roles: null },
  { href: "/chat", label: "Hỏi đáp", icon: MessageSquare, roles: null },
  { href: "/graph", label: "Đồ thị", icon: Network, roles: null },
  { href: "/admin", label: "Quản trị", icon: Shield, roles: ["admin"] },
  // Managers review data quality for their department, without the rest of admin.
  { href: "/admin/quality", label: "Chất lượng", icon: ShieldAlert, roles: ["manager"] },
  { href: "/account", label: "Tài khoản", icon: User, roles: null },
];

const roleLabels: Record<string, string> = {
  admin: "Quản trị viên",
  manager: "Quản lý",
  employee: "Nhân viên",
  guest: "Khách",
};

export function AppShell({
  children,
  role,
  name,
}: {
  children: React.ReactNode;
  role: string;
  name: string;
}) {
  const pathname = usePathname();
  const isChat = pathname.startsWith("/chat");
  const visibleLinks = links.filter((link) => !link.roles || link.roles.includes(role));
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  return (
    <div className="flex h-dvh flex-col">
      {/* Top bar */}
      <header className="relative z-20 shrink-0 border-b border-(--border) bg-(--surface)/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 sm:px-6">
          <Link href="/dashboard" className="flex shrink-0 items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-(--accent) font-display text-base font-semibold text-(--accent-fg)">
              K
            </span>
            <span className="display-title hidden text-lg sm:block">Knowledge OS</span>
          </Link>

          <nav className="ml-4 hidden items-center gap-1 md:flex">
            {visibleLinks.map((link) => {
              const Icon = link.icon;
              const active = pathname.startsWith(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? "page" : undefined}
                  className="nav-item py-1.5!"
                >
                  <Icon size={16} />
                  {link.label}
                </Link>
              );
            })}
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle />
            <Link
              href="/account"
              className="hidden items-center gap-2 rounded-full py-1 pl-1 pr-3 transition hover:bg-(--hover-bg) sm:flex"
              title={name}
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-(--text) text-[11px] font-semibold text-(--surface)">
                {initials || "U"}
              </span>
              <span className="leading-tight">
                <span className="block max-w-36 truncate text-sm font-medium">{name}</span>
                <span className="block text-[10px] text-(--text-tertiary)">
                  {roleLabels[role] ?? role}
                </span>
              </span>
            </Link>
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="rounded-lg p-2 text-(--text-secondary) transition hover:bg-(--danger-light) hover:text-(--danger)"
              title="Đăng xuất"
              aria-label="Đăng xuất"
            >
              <LogOut size={18} />
            </button>
          </div>
        </div>
      </header>

      <main
        className={cn(
          "min-h-0 flex-1",
          isChat ? "overflow-hidden" : "overflow-y-auto",
        )}
      >
        {children}
      </main>

      {/* Mobile bottom tab bar */}
      <nav
        className="grid shrink-0 border-t border-(--border) bg-(--surface) pb-[env(safe-area-inset-bottom)] md:hidden"
        style={{ gridTemplateColumns: `repeat(${visibleLinks.length}, minmax(0, 1fr))` }}
      >
        {visibleLinks.map((link) => {
          const Icon = link.icon;
          const active = pathname.startsWith(link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex flex-col items-center gap-0.5 py-2 text-[10px] transition-colors",
                active ? "font-semibold text-(--accent)" : "text-(--text-tertiary)",
              )}
            >
              <Icon size={20} strokeWidth={active ? 2.2 : 1.8} />
              {link.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
