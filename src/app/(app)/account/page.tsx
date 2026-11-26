import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { Building2, CalendarDays, Mail, ShieldCheck, UserRound } from "lucide-react";
import { requireSession } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { departments, users } from "@/lib/db/schema";

const roleLabels = {
  admin: "Quản trị viên",
  manager: "Quản lý",
  employee: "Nhân viên",
  guest: "Khách",
} as const;

export default async function AccountPage() {
  const session = await requireSession();
  const [account] = await db
    .select({
      name: users.name,
      email: users.email,
      role: users.role,
      active: users.active,
      approvalStatus: users.approvalStatus,
      departmentName: departments.name,
      createdAt: users.createdAt,
    })
    .from(users)
    .leftJoin(departments, eq(departments.id, users.departmentId))
    .where(eq(users.id, session.user.id))
    .limit(1);

  if (!account) notFound();

  const isActive = account.active && account.approvalStatus === "approved";
  const statusLabel = isActive
    ? "Đang hoạt động"
    : account.approvalStatus === "pending"
      ? "Chờ phê duyệt"
      : account.approvalStatus === "rejected"
        ? "Bị từ chối"
        : "Đã khóa";
  const statusTone = isActive
    ? "bg-(--success-light) text-(--success)"
    : account.approvalStatus === "pending"
      ? "bg-(--warning-light) text-(--warning)"
      : "bg-(--danger-light) text-(--danger)";
  const initials = account.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  const rows = [
    { icon: UserRound, label: "Họ và tên", value: account.name },
    { icon: Mail, label: "Email", value: account.email },
    { icon: ShieldCheck, label: "Vai trò", value: roleLabels[account.role] },
    { icon: Building2, label: "Phòng ban", value: account.departmentName ?? "Chưa được phân công" },
    {
      icon: CalendarDays,
      label: "Ngày tạo tài khoản",
      value: account.createdAt.toLocaleDateString("vi-VN", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }),
    },
  ];

  return (
    <div className="page-pad max-w-3xl! space-y-6">
      <section className="panel flex flex-wrap items-center gap-5 p-6">
        <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-(--accent) font-display text-2xl font-semibold text-(--accent-fg)">
          {initials || "U"}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="display-title truncate text-2xl">{account.name}</h1>
          <p className="truncate text-sm text-(--text-secondary)">{account.email}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${statusTone}`}>
          {statusLabel}
        </span>
      </section>

      <section aria-label="Thông tin cá nhân" className="panel overflow-hidden">
        <h2 className="border-b border-(--border) px-5 py-3.5 font-semibold">
          Thông tin tài khoản
        </h2>
        <dl className="divide-y divide-(--border)">
          {rows.map(({ icon: Icon, label, value }) => (
            <div key={label} className="flex items-center gap-4 px-5 py-3.5">
              <span className="rounded-lg bg-(--hover-bg) p-2 text-(--text-secondary)">
                <Icon size={16} />
              </span>
              <dt className="w-40 shrink-0 text-sm text-(--text-secondary)">{label}</dt>
              <dd className="min-w-0 flex-1 break-all text-sm font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
