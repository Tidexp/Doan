"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ShieldAlert, Users } from "lucide-react";

const TABS = [
  { href: "/admin", label: "Người dùng và hệ thống", icon: Users },
  { href: "/admin/quality", label: "Chất lượng dữ liệu", icon: ShieldAlert },
];

export function AdminTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Mục quản trị" className="-mb-2 flex gap-1 overflow-x-auto border-b border-(--line)">
      {TABS.map((tab) => {
        const active = tab.href === "/admin" ? pathname === "/admin" : pathname.startsWith(tab.href);
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-sm transition ${
              active ? "border-(--accent) font-semibold text-(--accent)" : "border-transparent text-(--muted) hover:text-(--text)"
            }`}
          >
            <Icon size={16} />
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
