"use client";

import Link from "next/link";
import { FormEvent, useMemo, useState } from "react";
import type { AiStatus } from "@/lib/ai-status";
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  Clock3,
  Cpu,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from "lucide-react";

type Role = "admin" | "manager" | "employee" | "guest";
type LoginMethod = "google" | "password";
type ApprovalStatus = "pending" | "approved" | "rejected";

type AdminUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  approvalStatus: ApprovalStatus;
  departmentId: string | null;
  departmentName: string | null;
};

type Department = { id: string; name: string; slug: string };

type AdminPayload = {
  users: AdminUser[];
  departments: Department[];
  duplicates: Array<{
    leftSourceId: string;
    leftTitle: string;
    rightSourceId: string;
    rightTitle: string;
    similarity: number;
    chunkPairs: number;
  }>;
  conflicts: Array<{
    id: string;
    leftSourceId: string;
    leftTitle: string;
    rightSourceId: string;
    rightTitle: string;
    subject: string | null;
    attribute: string | null;
    leftText: string;
    rightText: string;
    reason: string | null;
  }>;
};

type RosterImportRow = {
  line: number;
  name: string;
  email: string;
  role: Role;
  status: "ready" | "invalid" | "exists" | "duplicate" | "imported";
  message: string;
};

type UserFilter = "all" | "pending" | "approved" | "locked";

const ROLE_LABEL: Record<Role, string> = {
  admin: "Quản trị",
  manager: "Quản lý",
  employee: "Nhân viên",
  guest: "Khách",
};

const USER_FILTERS: { id: UserFilter; label: string }[] = [
  { id: "all", label: "Tất cả" },
  { id: "pending", label: "Chờ duyệt" },
  { id: "approved", label: "Đã duyệt" },
  { id: "locked", label: "Đã khóa" },
];

function approvalLabel(user: AdminUser) {
  if (user.approvalStatus === "pending") return "Chờ duyệt";
  if (user.approvalStatus === "rejected") return "Đã từ chối";
  return user.active ? "Đang hoạt động" : "Đã khóa";
}

function approvalStyle(user: AdminUser) {
  if (user.approvalStatus === "pending") {
    return "bg-(--warning-light) text-(--warning) ring-(--warning)/30";
  }
  if (user.approvalStatus === "rejected" || !user.active) {
    return "bg-(--danger-light) text-(--danger) ring-(--danger)/15";
  }
  return "bg-(--success-light) text-(--success) ring-(--success)/15";
}

export default function AdminPage({
  initialData,
  ai,
}: {
  initialData: AdminPayload;
  ai: AiStatus;
}) {
  const [data, setData] = useState<AdminPayload | null>(initialData);
  const [staleDocuments, setStaleDocuments] = useState(ai.staleDocuments);
  const [reprocessingAll, setReprocessingAll] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [userFilter, setUserFilter] = useState<UserFilter>("all");

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("employee");
  const [loginMethod, setLoginMethod] = useState<LoginMethod>("google");
  const [departmentId, setDepartmentId] = useState("");
  const [password, setPassword] = useState("");
  const [deptName, setDeptName] = useState("");

  const [rosterFile, setRosterFile] = useState<File | null>(null);
  const [rosterRows, setRosterRows] = useState<RosterImportRow[]>([]);
  const [rosterReadyCount, setRosterReadyCount] = useState(0);

  async function load() {
    const response = await fetch("/api/admin");
    const json = await response.json();
    if (!response.ok) throw new Error(json.error ?? "Không tải được dữ liệu quản trị.");
    setData(json);
  }

  async function createUser(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          role,
          departmentId: departmentId || null,
          loginMethod,
          ...(loginMethod === "password" && password ? { password } : {}),
        }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không tạo được tài khoản.");
      setNotice(
        json.tempPassword
          ? `Đã tạo ${json.user.email}. Mật khẩu tạm: ${json.tempPassword} (chỉ hiển thị một lần).`
          : `Đã tạo ${json.user.email}. Người dùng đăng nhập bằng Google với email này.`,
      );
      setName("");
      setEmail("");
      setPassword("");
      setRole("employee");
      setLoginMethod("google");
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Không tạo được tài khoản.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function createDepartment(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/departments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: deptName }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không tạo được phòng ban.");
      setDeptName("");
      setNotice(`Đã thêm phòng ban ${json.department.name}.`);
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Không tạo được phòng ban.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function patchUser(id: string, body: Record<string, unknown>) {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không cập nhật được.");
      if (json.tempPassword) {
        setNotice(`Mật khẩu mới của ${json.user.email}: ${json.tempPassword}`);
      }
      await load();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Không cập nhật được tài khoản.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function importRoster(commit: boolean) {
    if (!rosterFile) return;
    if (
      commit &&
      !window.confirm(
        `Tạo ${rosterReadyCount} tài khoản Google từ CSV? Các dòng lỗi hoặc email đã tồn tại sẽ được bỏ qua.`,
      )
    ) {
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    try {
      const formData = new FormData();
      formData.append("file", rosterFile);
      formData.append("commit", String(commit));
      const response = await fetch("/api/admin/users/import", {
        method: "POST",
        body: formData,
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không nhập được CSV.");

      setRosterRows(json.rows);
      setRosterReadyCount(json.readyCount);
      if (commit) {
        setNotice(`Đã tạo ${json.importedCount} tài khoản từ CSV.`);
        await load();
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Không nhập được CSV.",
      );
    } finally {
      setSaving(false);
    }
  }

  const reprocessAll = async (scope: "stale" | "all") => {
    const question =
      scope === "all"
        ? "Xử lý lại TẤT CẢ tài liệu bằng model hiện tại? Việc này có thể mất nhiều thời gian."
        : `Xử lý lại ${staleDocuments} tài liệu đang dùng vector của model khác?`;
    if (!window.confirm(question)) return;
    setReprocessingAll(true);
    setError("");
    try {
      const response = await fetch("/api/documents/reprocess-all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Không thể xử lý lại tài liệu.");
      setNotice(
        result.queued
          ? `Đã đưa ${result.queued} tài liệu vào hàng đợi xử lý lại. Theo dõi tiến độ ở trang Tài liệu.`
          : "Không có tài liệu nào cần xử lý lại.",
      );
      if (result.queued) setStaleDocuments(0);
    } catch (reprocessError) {
      setError(reprocessError instanceof Error ? reprocessError.message : "Không thể xử lý lại tài liệu.");
    } finally {
      setReprocessingAll(false);
    }
  };

  const pendingCount =
    data?.users.filter((user) => user.approvalStatus === "pending").length ?? 0;
  const activeCount =
    data?.users.filter(
      (user) => user.approvalStatus === "approved" && user.active,
    ).length ?? 0;
  const filteredUsers = useMemo(() => {
    if (!data) return [];
    const query = searchQuery.trim().toLowerCase();
    return data.users.filter((user) => {
      const matchesQuery =
        !query ||
        user.name.toLowerCase().includes(query) ||
        user.email.toLowerCase().includes(query) ||
        user.departmentName?.toLowerCase().includes(query);
      const matchesFilter =
        userFilter === "all" ||
        (userFilter === "pending" && user.approvalStatus === "pending") ||
        (userFilter === "approved" &&
          user.approvalStatus === "approved" &&
          user.active) ||
        (userFilter === "locked" &&
          (user.approvalStatus === "rejected" ||
            (user.approvalStatus === "approved" && !user.active)));
      return matchesQuery && matchesFilter;
    });
  }, [data, searchQuery, userFilter]);

  if (!data) return null;

  return (
    <div className="mx-auto max-w-360 space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-(--accent)">
            Workspace settings
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
            Quản trị
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-(--muted)">
            Quản lý quyền truy cập, yêu cầu tham gia và cơ cấu phòng ban của
            workspace.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 self-start rounded-full border border-(--line) bg-(--bg-elev) px-3 py-2 text-xs font-medium text-(--muted) sm:self-auto">
          <ShieldCheck size={15} className="text-(--accent)" />
          Quyền quản trị viên
        </span>
      </header>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-(--danger)/40 bg-(--danger-light) px-4 py-3 text-sm text-(--danger)"
        >
          <AlertCircle className="mt-0.5 shrink-0" size={17} />
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-(--success) bg-(--success-light) px-4 py-3 text-sm text-(--success)"
        >
          <Check className="mt-0.5 shrink-0" size={17} />
          <span>{notice}</span>
        </div>
      ) : null}

      <section
        aria-label="Model AI"
        className="flex flex-col gap-4 rounded-2xl border border-(--line) bg-(--bg-elev) p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"
      >
        <div className="flex items-start gap-3">
          <span className="rounded-xl bg-(--accent-light) p-2.5 text-(--accent)">
            <Cpu size={19} />
          </span>
          <div className="min-w-0">
            <h2 className="font-semibold">
              Model AI:{" "}
              {ai.provider === "local" ? "Nội bộ (Ollama)" : "Cloud (Gemini)"}
            </h2>
            <p className="mt-1 text-sm text-(--muted)">
              Trả lời: <code>{ai.chatModel}</code> · Vector: <code>{ai.embeddingModel}</code>
            </p>
            <p className={`mt-1 text-sm ${staleDocuments ? "text-(--warning)" : "text-(--muted)"}`}>
              {staleDocuments
                ? `${staleDocuments} tài liệu còn vector của model khác, cần xử lý lại để tìm kiếm đúng.`
                : "Mọi tài liệu đã dùng model hiện tại. Đổi model bằng LLM_PROVIDER trong file env."}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {staleDocuments ? (
            <button
              type="button"
              disabled={reprocessingAll}
              onClick={() => void reprocessAll("stale")}
              className="inline-flex items-center gap-2 rounded-xl bg-(--accent) px-3 py-2 text-sm font-medium text-(--accent-fg) disabled:opacity-50"
            >
              <RefreshCw size={15} className={reprocessingAll ? "animate-spin" : ""} />
              Xử lý lại {staleDocuments} tài liệu
            </button>
          ) : null}
          <button
            type="button"
            disabled={reprocessingAll}
            onClick={() => void reprocessAll("all")}
            className="inline-flex items-center gap-2 rounded-xl border border-(--line) bg-(--surface-elevated) px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            <RefreshCw size={15} className={reprocessingAll ? "animate-spin" : ""} />
            Xử lý lại tất cả
          </button>
        </div>
      </section>

      <section
        aria-label="Thống kê quản trị"
        className="grid grid-cols-2 gap-3 xl:grid-cols-4"
      >
        {[
          {
            label: "Tổng người dùng",
            value: data.users.length,
            detail: "Tài khoản trong workspace",
            icon: Users,
            tone: "bg-gradient-to-br from-[var(--accent)]/10 to-[var(--surface)] text-[var(--accent)] border-2 border-[var(--accent)]/30",
          },
          {
            label: "Chờ phê duyệt",
            value: pendingCount,
            detail: "Yêu cầu cần xem xét",
            icon: Clock3,
            tone: "bg-(--warning-light) text-(--warning)",
          },
          {
            label: "Đang hoạt động",
            value: activeCount,
            detail: "Có thể truy cập hệ thống",
            icon: ShieldCheck,
            tone: "bg-[var(--success-light)] text-[var(--success)]",
          },
          {
            label: "Phòng ban",
            value: data.departments.length,
            detail: "Nhóm quyền truy cập tài liệu",
            icon: Building2,
            tone: "bg-sky-50 text-sky-700",
          },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <article
              key={stat.label}
              className="rounded-2xl border border-(--line) bg-(--bg-elev) p-4 sm:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm text-(--muted)">{stat.label}</p>
                  <p className="mt-2 text-3xl font-semibold tracking-tight">
                    {stat.value}
                  </p>
                </div>
                <span className={`rounded-xl p-2.5 ${stat.tone}`}>
                  <Icon size={19} />
                </span>
              </div>
              <p className="mt-3 text-xs text-(--muted)">{stat.detail}</p>
            </article>
          );
        })}
      </section>

      {pendingCount > 0 ? (
        <section className="rounded-2xl border border-(--warning)/40 bg-(--warning-light) p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <span className="rounded-xl bg-(--surface-elevated) p-2.5 text-(--warning) shadow-sm">
              <Clock3 size={18} />
            </span>
            <div>
              <h2 className="font-semibold text-(--warning)">
                Có {pendingCount} yêu cầu đang chờ
              </h2>
              <p className="mt-1 text-sm leading-6 text-(--warning)">
                Xem xét email và phê duyệt quyền truy cập trước khi người dùng
                vào workspace.
              </p>
              <button
                type="button"
                onClick={() => {
                  setUserFilter("pending");
                  document
                    .getElementById("user-access")
                    ?.scrollIntoView({ behavior: "smooth" });
                }}
                className="mt-3 inline-flex items-center gap-2 rounded-lg bg-(--danger) px-3 py-2 text-xs font-semibold text-(--accent-fg) transition hover:opacity-90"
              >
                Xem yêu cầu
                <Clock3 size={14} />
              </button>
            </div>
          </div>
        </section>
      ) : null}

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,.8fr)]">
        <form
          onSubmit={createUser}
          className="rounded-2xl border border-(--line) bg-(--bg-elev) p-5 sm:p-6"
        >
          <div className="mb-5 flex items-start gap-3">
            <span className="rounded-xl bg-(--accent-light) p-2.5 text-(--accent)">
              <UserPlus size={19} />
            </span>
            <div>
              <h2 className="font-semibold">Tạo tài khoản</h2>
              <p className="mt-1 text-sm text-(--muted)">
                Cấp quyền trực tiếp cho một người dùng.
              </p>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium text-(--muted)">
              Họ tên
              <input
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                placeholder="Ví dụ: Nguyễn Minh Anh"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label className="space-y-1.5 text-xs font-medium text-(--muted)">
              Email đăng nhập
              <input
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                placeholder="name@example.com"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <label className="space-y-1.5 text-xs font-medium text-(--muted)">
              Phương thức đăng nhập
              <select
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                value={loginMethod}
                onChange={(event) =>
                  setLoginMethod(event.target.value as LoginMethod)
                }
              >
                <option value="google">Google</option>
                <option value="password">Email và mật khẩu</option>
              </select>
            </label>
            <label className="space-y-1.5 text-xs font-medium text-(--muted)">
              Vai trò
              <select
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                value={role}
                onChange={(event) => setRole(event.target.value as Role)}
              >
                {Object.entries(ROLE_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1.5 text-xs font-medium text-(--muted) sm:col-span-2">
              Phòng ban
              <select
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                value={departmentId}
                onChange={(event) => setDepartmentId(event.target.value)}
              >
                <option value="">Không thuộc phòng ban</option>
                {data.departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
            </label>
            {loginMethod === "password" ? (
              <label className="space-y-1.5 text-xs font-medium text-(--muted) sm:col-span-2">
                Mật khẩu tạm
                <input
                  className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm font-normal text-(--ink) outline-none focus:border-(--accent)"
                  placeholder="Để trống để tự tạo mật khẩu"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={8}
                />
              </label>
            ) : null}
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-(--line) pt-4">
            <p className="text-xs text-(--muted)">
              Google yêu cầu email tài khoản khớp email Google của người dùng.
            </p>
            <button
              disabled={saving}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-(--accent) px-4 text-sm font-medium text-(--accent-fg) transition hover:bg-(--accent-hover) disabled:opacity-50"
            >
              <Plus size={16} />
              Tạo tài khoản
            </button>
          </div>
        </form>

        <div className="flex flex-col gap-4">
          <form
            onSubmit={createDepartment}
            className="rounded-2xl border border-(--line) bg-(--bg-elev) p-5"
          >
            <div className="mb-4 flex items-start gap-3">
              <span className="rounded-xl bg-sky-50 p-2.5 text-sky-700">
                <Building2 size={18} />
              </span>
              <div>
                <h2 className="font-semibold">Phòng ban</h2>
                <p className="mt-1 text-sm text-(--muted)">
                  Tạo nhóm để phân quyền tài liệu.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <input
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm outline-none focus:border-(--accent)"
                placeholder="Tên phòng ban"
                value={deptName}
                onChange={(event) => setDeptName(event.target.value)}
                required
              />
              <button
                disabled={saving}
                aria-label="Thêm phòng ban"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-(--line) bg-(--surface-elevated) text-(--accent) transition hover:bg-(--hover-bg) disabled:opacity-50"
              >
                <Plus size={18} />
              </button>
            </div>
            {data.departments.length ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {data.departments.map((department) => (
                  <span
                    key={department.id}
                    className="rounded-full border border-(--line) bg-(--surface-elevated) px-3 py-1.5 text-xs text-(--muted)"
                  >
                    {department.name}
                  </span>
                ))}
              </div>
            ) : null}
          </form>

          <section className="flex-1 rounded-2xl border-2 border-[var(--accent)]/30 bg-gradient-to-br from-[var(--accent)]/5 to-[var(--surface-elevated)] p-5 text-[var(--text)] shadow-lg">
            <div className="flex items-start gap-3">
              <span className="rounded-xl bg-[var(--accent)]/15 p-2.5 text-[var(--accent)]">
                <FileSpreadsheet size={18} />
              </span>
              <div>
                <h2 className="font-semibold text-[var(--accent)]">Nhập nhiều người dùng</h2>
                <p className="mt-1 text-sm leading-6 text-[var(--text-secondary)]">
                  Thêm danh sách từ CSV, xem trước dữ liệu rồi xác nhận một lần.
                  Không cần tạo từng tài khoản thủ công.
                </p>
              </div>
            </div>
            <a
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)] underline underline-offset-4 hover:text-[var(--accent-hover)]"
              download="user-roster-template.csv"
              href={`data:text/csv;charset=utf-8,${encodeURIComponent("name,email,role,department\n")}`}
            >
              Tải mẫu CSV
            </a>
            <div className="mt-4 flex flex-col gap-3">
              <input
                type="file"
                accept=".csv,text/csv"
                aria-label="Chọn tệp CSV"
                className="block w-full text-xs text-[var(--text-secondary)] file:mr-3 file:rounded-lg file:border-0 file:bg-[var(--accent)] file:px-3 file:py-2 file:text-xs file:font-semibold file:text-[var(--accent-fg)] hover:file:bg-[var(--accent-hover)]"
                onChange={(event) => {
                  setRosterFile(event.target.files?.[0] ?? null);
                  setRosterRows([]);
                  setRosterReadyCount(0);
                }}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving || !rosterFile}
                  onClick={() => importRoster(false)}
                  className="min-h-9 rounded-lg border border-(--accent-fg)/30 px-3 text-xs font-medium text-(--accent-fg) transition hover:bg-(--surface-elevated)/10 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Xem trước CSV
                </button>
                {rosterReadyCount > 0 ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => importRoster(true)}
                    className="min-h-9 rounded-lg bg-(--surface-elevated) px-3 text-xs font-semibold text-(--ink) transition hover:bg-(--hover-bg) disabled:opacity-50"
                  >
                    Nhập {rosterReadyCount} tài khoản
                  </button>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      </section>

      {rosterRows.length > 0 ? (
        <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
          <div className="flex flex-col gap-2 border-b border-(--line) px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div>
              <h2 className="font-semibold">Xem trước danh sách CSV</h2>
              <p className="mt-1 text-xs text-(--muted)">
                {rosterReadyCount} dòng sẵn sàng · {rosterRows.length} dòng tổng
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setRosterRows([]);
                setRosterReadyCount(0);
              }}
              className="inline-flex items-center gap-1 self-start text-xs text-(--muted) hover:text-(--ink)"
            >
              <X size={14} />
              Đóng xem trước
            </button>
          </div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full min-w-175 text-left text-sm">
              <thead className="sticky top-0 bg-(--hover-bg) text-[10px] uppercase tracking-[0.12em] text-(--muted)">
                <tr>
                  <th className="px-4 py-3">Dòng</th>
                  <th className="px-4 py-3">Tên</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Vai trò</th>
                  <th className="px-4 py-3">Kết quả</th>
                </tr>
              </thead>
              <tbody>
                {rosterRows.map((row) => (
                  <tr
                    key={`${row.line}-${row.email}`}
                    className="border-t border-(--line)"
                  >
                    <td className="px-4 py-3 text-xs text-(--muted)">
                      {row.line}
                    </td>
                    <td className="px-4 py-3">{row.name || "—"}</td>
                    <td className="px-4 py-3">{row.email || "—"}</td>
                    <td className="px-4 py-3">{ROLE_LABEL[row.role]}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${
                          row.status === "ready"
                            ? "bg-(--success-light) text-(--success)"
                            : "bg-(--warning-light) text-(--warning)"
                        }`}
                      >
                        {row.message}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section
        id="user-access"
        className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)"
      >
        <div className="border-b border-(--line) px-4 py-5 sm:px-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="font-semibold">Người dùng và quyền truy cập</h2>
              <p className="mt-1 text-sm text-(--muted)">
                Phê duyệt yêu cầu, phân vai trò và quản lý trạng thái tài khoản.
              </p>
            </div>
            <div className="relative w-full lg:max-w-sm">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--muted)"
                size={17}
              />
              <input
                type="search"
                aria-label="Tìm người dùng"
                placeholder="Tìm theo tên, email, phòng ban..."
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="min-h-10 w-full rounded-lg border border-(--border) bg-(--surface-elevated) pl-10 pr-3 text-sm outline-none placeholder:text-(--text-tertiary) focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
              />
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {USER_FILTERS.map((filter) => {
              const count =
                filter.id === "all"
                  ? data.users.length
                  : filter.id === "pending"
                    ? pendingCount
                    : filter.id === "approved"
                      ? activeCount
                      : data.users.filter(
                          (user) =>
                            user.approvalStatus === "rejected" ||
                            (user.approvalStatus === "approved" && !user.active),
                        ).length;
              return (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={userFilter === filter.id}
                  onClick={() => setUserFilter(filter.id)}
                  className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                    userFilter === filter.id
                      ? "border-[var(--text)] bg-[var(--text)] text-[var(--bg)]"
                      : "border-(--line) bg-(--surface-elevated) text-(--muted) hover:text-(--ink)"
                  }`}
                >
                  {filter.label}
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                      userFilter === filter.id
                        ? "bg-(--surface-elevated)/15 text-(--surface-elevated)"
                        : "bg-(--surface)"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {filteredUsers.length ? (
          <div className="overflow-x-auto">
            <div className="min-w-225">
              <div className="grid grid-cols-[minmax(180px,1.2fr)_minmax(220px,1.5fr)_130px_170px_135px_minmax(155px,auto)] items-center gap-3 border-b border-(--line) bg-(--hover-bg) px-4 py-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-(--muted) sm:px-6">
                <span>Người dùng</span>
                <span>Email</span>
                <span>Vai trò</span>
                <span>Phòng ban</span>
                <span>Trạng thái</span>
                <span className="text-right">Thao tác</span>
              </div>
              {filteredUsers.map((user) => (
                <div
                  key={user.id}
                  className="grid grid-cols-[minmax(180px,1.2fr)_minmax(220px,1.5fr)_130px_170px_135px_minmax(155px,auto)] items-center gap-3 border-b border-(--line) px-4 py-3.5 transition last:border-b-0 hover:bg-(--hover-bg) sm:px-6"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-(--accent-light) text-xs font-semibold text-(--accent)">
                      {user.name
                        .trim()
                        .split(/\s+/)
                        .slice(-2)
                        .map((part) => part[0]?.toUpperCase())
                        .join("")}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{user.name}</p>
                      <p className="truncate text-xs text-(--muted)">
                        {user.departmentName ?? "Chưa phân phòng ban"}
                      </p>
                    </div>
                  </div>
                  <span className="truncate text-sm text-(--muted)">
                    {user.email}
                  </span>
                  <select
                    aria-label={`Vai trò của ${user.name}`}
                    className="min-h-9 rounded-lg border border-(--line) bg-(--surface-elevated) px-2 text-xs outline-none focus:border-(--accent)"
                    value={user.role}
                    onChange={(event) =>
                      patchUser(user.id, { role: event.target.value as Role })
                    }
                    disabled={saving || user.approvalStatus !== "approved"}
                  >
                    {Object.entries(ROLE_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`Phòng ban của ${user.name}`}
                    className="min-h-9 rounded-lg border border-(--line) bg-(--surface-elevated) px-2 text-xs outline-none focus:border-(--accent)"
                    value={user.departmentId ?? ""}
                    onChange={(event) =>
                      patchUser(user.id, {
                        departmentId: event.target.value || null,
                      })
                    }
                    disabled={saving || user.approvalStatus !== "approved"}
                  >
                    <option value="">Không có phòng ban</option>
                    {data.departments.map((department) => (
                      <option key={department.id} value={department.id}>
                        {department.name}
                      </option>
                    ))}
                  </select>
                  <span
                    className={`inline-flex w-fit items-center rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${approvalStyle(user)}`}
                  >
                    {approvalLabel(user)}
                  </span>
                  <div className="flex justify-end gap-2">
                    {user.approvalStatus === "pending" ? (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            patchUser(user.id, {
                              approvalStatus: "approved",
                            })
                          }
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-(--success) px-2.5 text-xs font-semibold text-(--accent-fg) transition hover:bg-(--success-hover) disabled:opacity-50"
                        >
                          <Check size={13} />
                          Duyệt
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            patchUser(user.id, {
                              approvalStatus: "rejected",
                            })
                          }
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-(--danger)/40 px-2.5 text-xs font-medium text-(--danger) transition hover:bg-(--danger-light) disabled:opacity-50"
                        >
                          <X size={13} />
                          Từ chối
                        </button>
                      </>
                    ) : user.approvalStatus === "rejected" ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          patchUser(user.id, { approvalStatus: "approved" })
                        }
                        className="min-h-8 rounded-lg border border-(--success) px-2.5 text-xs font-semibold text-(--success) transition hover:bg-(--success-light) disabled:opacity-50"
                      >
                        Duyệt lại
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            patchUser(user.id, { resetPassword: true })
                          }
                          className="min-h-8 rounded-lg border border-(--line) bg-(--surface-elevated) px-2.5 text-xs font-medium text-(--muted) transition hover:text-(--ink) disabled:opacity-50"
                        >
                          Reset MK
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            patchUser(user.id, { active: !user.active })
                          }
                          className={`min-h-8 rounded-lg px-2.5 text-xs font-semibold transition disabled:opacity-50 ${
                            user.active
                              ? "border border-(--danger) text-(--danger) hover:bg-(--danger-light)"
                              : "bg-(--success) text-(--accent-fg) hover:bg-(--success-hover)"
                          }`}
                        >
                          {user.active ? "Khóa" : "Mở"}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="px-6 py-12 text-center">
            <Users className="mx-auto text-(--muted)" size={24} />
            <h3 className="mt-3 font-semibold">Không tìm thấy người dùng</h3>
            <p className="mt-1 text-sm text-(--muted)">
              Thử đổi từ khóa hoặc bộ lọc trạng thái.
            </p>
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
        <div className="border-b border-(--line) px-4 py-4 sm:px-6">
          <h2 className="font-semibold">Mâu thuẫn thông tin</h2>
          <p className="mt-1 text-sm text-(--muted)">
            Cùng một chủ thể và thuộc tính nhưng các tài liệu ghi giá trị khác nhau (phát hiện qua đồ thị tri thức, LLM xác nhận).
          </p>
        </div>
        {(data.conflicts ?? []).length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-5 text-sm text-(--muted) sm:px-6">
            <span className="rounded-lg bg-(--success-light) p-2 text-(--success)">
              <Check size={16} />
            </span>
            Chưa phát hiện mâu thuẫn.
          </div>
        ) : (
          <div className="divide-y divide-(--line)">
            {data.conflicts.map((conflict) => (
              <div key={conflict.id} className="space-y-2 px-4 py-4 text-sm sm:px-6">
                <div className="flex flex-wrap items-center gap-2">
                  <AlertTriangle size={15} className="shrink-0 text-(--danger)" />
                  <span className="font-medium">
                    {conflict.subject && conflict.attribute
                      ? `${conflict.subject} · ${conflict.attribute}`
                      : "Mâu thuẫn trong cùng tài liệu"}
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {[
                    { id: conflict.leftSourceId, title: conflict.leftTitle, text: conflict.leftText },
                    { id: conflict.rightSourceId, title: conflict.rightTitle, text: conflict.rightText },
                  ].map((side, index) => (
                    <div key={index} className="rounded-lg border border-(--line) bg-(--bg) px-3 py-2">
                      <p className="font-medium text-(--text)">“{side.text}”</p>
                      <Link
                        href={`/documents/${side.id}`}
                        className="mt-1 block truncate text-xs text-(--muted) hover:text-(--accent)"
                      >
                        {side.title}
                      </Link>
                    </div>
                  ))}
                </div>
                {conflict.reason && <p className="text-xs text-(--muted)">{conflict.reason}</p>}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
        <div className="border-b border-(--line) px-4 py-4 sm:px-6">
          <h2 className="font-semibold">Tài liệu tương tự cần xem xét</h2>
          <p className="mt-1 text-sm text-(--muted)">
            Các cặp tài liệu có đoạn nội dung gần trùng lặp (độ tương đồng embedding ≥ 92%).
          </p>
        </div>
        {data.duplicates.length === 0 ? (
          <div className="flex items-center gap-3 px-4 py-5 text-sm text-(--muted) sm:px-6">
            <span className="rounded-lg bg-(--success-light) p-2 text-(--success)">
              <Check size={16} />
            </span>
            Chưa phát hiện tài liệu gần trùng lặp.
          </div>
        ) : (
          <div className="divide-y divide-(--line)">
            {data.duplicates.map((duplicate) => (
              <div
                key={`${duplicate.leftSourceId}-${duplicate.rightSourceId}`}
                className="flex flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6"
              >
                <span className="min-w-0 truncate">
                  <Link href={`/documents/${duplicate.leftSourceId}`} className="hover:text-(--accent)">
                    {duplicate.leftTitle}
                  </Link>
                  <span className="mx-2 text-(--muted)">↔</span>
                  <Link href={`/documents/${duplicate.rightSourceId}`} className="hover:text-(--accent)">
                    {duplicate.rightTitle}
                  </Link>
                </span>
                <span className="shrink-0 rounded-full bg-(--warning-light) px-2.5 py-1 text-xs font-medium text-(--warning)">
                  {(duplicate.similarity * 100).toFixed(1)}% · {duplicate.chunkPairs} cặp đoạn
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
