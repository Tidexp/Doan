"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { CircleUserRound, FolderOpen, House, LogOut, MessageCircleQuestion, Network, Scale, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { FileColoursProvider } from "./file-colours";
import { useTheme } from "./theme-toggle";

const links = [
  { href: "/dashboard", label: "Trang chủ", icon: House, roles: null },
  { href: "/chat", label: "Hỏi đáp", icon: MessageCircleQuestion, roles: null },
  { href: "/documents", label: "Tài liệu", icon: FolderOpen, roles: null },
  { href: "/graph", label: "Đồ thị", icon: Network, roles: null },
  { href: "/admin/quality", label: "Đối chiếu", icon: Scale, roles: ["admin", "manager"] },
  { href: "/admin", label: "Quản trị", icon: Settings2, roles: ["admin"] },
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
  colours,
}: {
  children: React.ReactNode;
  role: string;
  name: string;
  colours: Record<string, number>;
}) {
  const pathname = usePathname();
  const theme = useTheme();
  const isChat = pathname.startsWith("/chat");
  const visibleLinks = links.filter((link) => !link.roles || link.roles.includes(role));
  const isOpen = (href: string) => (href === "/admin" ? pathname === href : pathname.startsWith(href));
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  return (
    <FileColoursProvider value={colours}>
      <div className="flex h-dvh flex-col md:flex-row">
        {/* The spine of the file */}
        <aside className="spine hidden w-24 shrink-0 flex-col pb-4 pt-4 md:flex">
          <Link href="/dashboard" className="spine-label mx-3 px-1 py-3 text-[13.5px]" title="Về trang chủ">
            Knowledge
            <span className="block text-[26px] leading-none">OS</span>
          </Link>

          <nav aria-label="Các mục" className="mt-5 flex flex-1 flex-col gap-1">
            {visibleLinks.map(({ href, label, icon: Icon }) => (
              <Link key={href} href={href} aria-current={isOpen(href) ? "page" : undefined} className="spine-tab">
                <Icon size={21} strokeWidth={1.75} />
                {label}
              </Link>
            ))}
          </nav>

          <Menu.Root>
            <Menu.Trigger
              className="spine-ring mx-auto h-14 w-14 shrink-0 text-[15px] font-semibold"
              aria-label={`Tài khoản: ${name}`}
              title={name}
            >
              {initials || <CircleUserRound size={20} />}
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                side="right"
                align="end"
                sideOffset={10}
                className="z-50 w-64 rounded-xl border border-(--border) bg-(--surface-elevated) p-2 text-sm text-(--text) shadow-(--shadow-soft)"
              >
                <Menu.Label className="px-2.5 pb-2 pt-1">
                  <span className="block truncate font-semibold">{name}</span>
                  <span className="block text-xs text-(--text-tertiary)">{roleLabels[role] ?? role}</span>
                </Menu.Label>
                <Menu.Item asChild>
                  <Link href="/account" className="menu-item">
                    <CircleUserRound size={17} /> Tài khoản của tôi
                  </Link>
                </Menu.Item>
                <Menu.Item className="menu-item" onSelect={theme.toggle}>
                  <theme.Icon size={17} /> {theme.label}
                </Menu.Item>
                <Menu.Item className="menu-item" onSelect={() => void signOut({ callbackUrl: "/login" })}>
                  <LogOut size={17} /> Đăng xuất
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </aside>

        <main className={cn("min-h-0 min-w-0 flex-1", isChat ? "overflow-hidden" : "overflow-y-auto")}>{children}</main>

        {/* Phones: the sections at the bottom; the account page leads to the rest. */}
        <nav aria-label="Các mục" className="spine flex shrink-0 px-1 pb-[env(safe-area-inset-bottom)] md:hidden">
          {[...visibleLinks.filter(({ href }) => href !== "/admin"), { href: "/account", label: "Tôi", icon: CircleUserRound }].map(({ href, label, icon: Icon }) => {
            const active = isOpen(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "mb-1 flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-b-lg px-0.5 pb-1.5 pt-2 text-xs font-medium font-stretch-[84%]",
                  active && "bg-(--bg) font-semibold text-(--text)",
                )}
              >
                <Icon size={20} strokeWidth={1.75} />
                <span className="whitespace-nowrap">{label}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </FileColoursProvider>
  );
}
