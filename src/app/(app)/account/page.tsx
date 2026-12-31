import Link from "next/link";
import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { SignOutButton } from "@/components/sign-out-button";
import { ThemeToggle } from "@/components/theme-toggle";
import { requireSession } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { departments, users } from "@/lib/db/schema";

export const metadata = { title: "Tài khoản" };

const ROLES = {
  admin: "Quản trị viên: xem được mọi văn bản",
  manager: "Quản lý: xem và đối chiếu văn bản của phòng ban mình",
  employee: "Nhân viên: xem văn bản của phòng ban mình",
  guest: "Khách: xem văn bản của phòng ban mình, không tải lên được",
} as const;

export default async function AccountPage() {
  const session = await requireSession();
  const [account] = await db
    .select({
      name: users.name,
      email: users.email,
      role: users.role,
      departmentName: departments.name,
      createdAt: users.createdAt,
    })
    .from(users)
    .leftJoin(departments, eq(departments.id, users.departmentId))
    .where(eq(users.id, session.user.id))
    .limit(1);
  if (!account) notFound();

  const facts = [
    ["Email", account.email],
    ["Phòng ban", account.departmentName ?? "Chưa được phân công"],
    ["Quyền", ROLES[account.role]],
    ["Tạo ngày", account.createdAt.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })],
  ];

  return (
    <div className="page-pad max-w-3xl!">
      <h1 className="display-title text-[28px] sm:text-4xl">{account.name}</h1>
      <dl className="mt-6 border-t-2 border-(--text)">
        {facts.map(([label, value]) => (
          <div key={label} className="grid gap-x-6 border-b border-(--border) py-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-(--text-secondary)">{label}</dt>
            <dd className="wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm text-(--text-secondary)">Cần đổi thông tin hay mật khẩu, bạn liên hệ quản trị viên.</p>
      <div className="mt-8 flex flex-wrap gap-2">
        {account.role === "admin" ? (
          <Link href="/admin" className="btn-ghost md:hidden">
            Trang quản trị
          </Link>
        ) : null}
        <ThemeToggle />
        <SignOutButton />
      </div>
    </div>
  );
}
