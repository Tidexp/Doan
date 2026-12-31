"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { FileSpreadsheet, RefreshCw, Search, UserPlus } from "lucide-react";
import { useFileStyle } from "@/components/file-colours";
import { Modal } from "@/components/modal";
import type { AiStatus } from "@/lib/ai-status";
import { fold } from "@/lib/utils";

type Role = "admin" | "manager" | "employee" | "guest";

type User = {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  approvalStatus: "pending" | "approved" | "rejected";
  departmentId: string | null;
};

type Department = { id: string; name: string };

type RosterRow = {
  line: number;
  name: string;
  email: string;
  role: Role;
  status: "ready" | "invalid" | "exists" | "duplicate" | "imported";
  message: string;
};

const ROLES: Record<Role, string> = {
  admin: "Quản trị viên",
  manager: "Quản lý",
  employee: "Nhân viên",
  guest: "Khách",
};

const STATES = {
  pending: { label: "Chờ duyệt", colour: "" },
  active: { label: "Đang dùng", colour: "text-(--success)" },
  locked: { label: "Đã khóa", colour: "text-(--danger)" },
  rejected: { label: "Đã từ chối", colour: "text-(--danger)" },
};
const stateOf = (user: User) => (user.approvalStatus !== "approved" ? user.approvalStatus : user.active ? "active" : "locked");

const FILTERS = [
  { value: "all", label: "Tất cả" },
  { value: "active", label: "Đang dùng" },
  { value: "closed", label: "Đã khóa, từ chối" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];
const passes = (user: User, filter: Filter) => filter === "all" || (stateOf(user) === "active") === (filter === "active");

function RoleSelect({ label, ...select }: { label: string } & React.ComponentProps<"select">) {
  return (
    <select aria-label={label} className="field py-1.5 text-sm font-normal" {...select}>
      {Object.entries(ROLES).map(([value, name]) => (
        <option key={value} value={value}>
          {name}
        </option>
      ))}
    </select>
  );
}

function DepartmentSelect({ label, departments, ...select }: { label: string; departments: Department[] } & React.ComponentProps<"select">) {
  return (
    <select aria-label={label} className="field py-1.5 text-sm font-normal" {...select}>
      <option value="">Không thuộc phòng ban</option>
      {departments.map((department) => (
        <option key={department.id} value={department.id}>
          {department.name}
        </option>
      ))}
    </select>
  );
}

const Labelled = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block text-sm font-semibold">
    <span className="mb-1.5 block">{label}</span>
    {children}
  </label>
);

export default function AdminClient({ users, departments, ai }: { users: User[]; departments: Department[]; ai: AiStatus }) {
  const router = useRouter();
  const fileStyle = useFileStyle();
  const [sending, setSending] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = sending || refreshing;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<ReactNode>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<"user" | "roster" | null>(null);
  const [withPassword, setWithPassword] = useState(false);
  const [roster, setRoster] = useState<{ file: File; rows: RosterRow[]; ready: number } | null>(null);

  /** Sends a change and shows the new state of the page; null if it was refused. */
  async function send<T>(url: string, method: "POST" | "PATCH", body: object, failure: string): Promise<T | null> {
    setSending(true);
    setError("");
    setNotice(null);
    try {
      const response = await fetch(url, {
        method,
        ...(body instanceof FormData ? { body } : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? failure);
      startRefresh(() => router.refresh());
      return json;
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : failure);
      return null;
    } finally {
      setSending(false);
    }
  }

  const passwordNotice = (email: string, password: string) => (
    <>
      Mật khẩu tạm của {email}: <code className="select-all bg-(--marker) px-1.5 py-0.5 font-semibold">{password}</code>. Hãy chép lại
      ngay, mật khẩu chỉ hiện một lần.
    </>
  );

  async function patchUser(user: User, change: Partial<User> & { resetPassword?: boolean }) {
    const json = await send<{ tempPassword?: string }>(`/api/admin/users/${user.id}`, "PATCH", change, "Không cập nhật được tài khoản.");
    if (json?.tempPassword) setNotice(passwordNotice(user.email, json.tempPassword));
  }

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { departmentId, password, ...form } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const json = await send<{ user: User; tempPassword?: string }>(
      "/api/admin/users",
      "POST",
      { ...form, departmentId: departmentId || null, ...(password ? { password } : {}) },
      "Không tạo được tài khoản.",
    );
    if (!json) return;
    setOpen(null);
    setNotice(
      json.tempPassword
        ? passwordNotice(json.user.email, json.tempPassword)
        : `Đã tạo tài khoản ${json.user.email}. Người dùng đăng nhập bằng Google với email này.`,
    );
  }

  async function createDepartment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const json = await send<{ department: Department }>(
      "/api/admin/departments",
      "POST",
      Object.fromEntries(new FormData(form)),
      "Không tạo được phòng ban.",
    );
    if (!json) return;
    form.reset();
    setNotice(`Đã thêm phòng ban ${json.department.name}.`);
  }

  /** Reads a list of people: first to show what would happen, then to create the accounts. */
  async function importRoster(file: File, commit: boolean) {
    const body = new FormData();
    body.append("file", file);
    body.append("commit", String(commit));
    const json = await send<{ rows: RosterRow[]; readyCount: number; importedCount: number }>(
      "/api/admin/users/import",
      "POST",
      body,
      "Không đọc được danh sách.",
    );
    if (!json) return setRoster(null);
    if (commit) {
      setOpen(null);
      setNotice(`Đã tạo ${json.importedCount} tài khoản từ danh sách.`);
    } else setRoster({ file, rows: json.rows, ready: json.readyCount });
  }

  async function reprocess(scope: "stale" | "all") {
    const question =
      scope === "all"
        ? "Xử lý lại tất cả tài liệu bằng mô hình hiện tại? Việc này mất nhiều thời gian và dùng hạn mức AI."
        : `Xử lý lại ${ai.staleDocuments} tài liệu theo mô hình hiện tại?`;
    if (!window.confirm(question)) return;
    const json = await send<{ queued: number }>("/api/documents/reprocess-all", "POST", { scope }, "Không xử lý lại được tài liệu.");
    if (!json) return;
    setNotice(
      json.queued
        ? `Đang xử lý lại ${json.queued} tài liệu. Theo dõi tiến độ ở trang Tài liệu.`
        : "Không có tài liệu nào cần xử lý lại.",
    );
  }

  const pending = users.filter((user) => user.approvalStatus === "pending");
  const known = users.filter((user) => user.approvalStatus !== "pending");
  const nameOf = (departmentId: string | null) => departments.find((department) => department.id === departmentId)?.name ?? "";
  const listed = known.filter(
    (user) => passes(user, filter) && fold(`${user.name} ${user.email} ${nameOf(user.departmentId)}`).includes(fold(query.trim())),
  );

  const alert = error ? (
    <p role="alert" className="mb-5 border-2 border-(--danger) bg-(--danger-light) px-4 py-3">
      {error}
    </p>
  ) : null;

  return (
    <div className="page-pad">
      <header className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
        <div className="max-w-[60ch]">
          <h1 className="display-title text-[28px] sm:text-4xl">Quản trị</h1>
          <p className="mt-2 text-(--text-secondary)">
            Ai được vào và thuộc phòng ban nào. Trừ quản trị viên, mỗi người chỉ xem được văn bản của phòng ban mình, văn bản
            được chia sẻ cho phòng ban và văn bản tự tải lên.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setError("");
              setRoster(null);
              setOpen("roster");
            }}
            className="btn-ghost"
          >
            <FileSpreadsheet size={17} /> Nhập từ danh sách
          </button>
          <button
            type="button"
            onClick={() => {
              setError("");
              setWithPassword(false);
              setOpen("user");
            }}
            className="btn-primary"
          >
            <UserPlus size={17} /> Thêm người dùng
          </button>
        </div>
      </header>

      <div className="mt-6">
        {open ? null : alert}
        {notice ? (
          <p role="status" className="mb-5 border-l-4 border-(--success) bg-(--success-light) px-4 py-3">
            {notice}
          </p>
        ) : null}
      </div>

      {pending.length ? (
        <section aria-labelledby="pending-title" className="mb-10">
          <h2 id="pending-title" className="border-b-2 border-(--text) pb-2 text-lg font-semibold">
            Chờ duyệt <span className="text-sm font-normal tabular-nums text-(--text-secondary)">{pending.length}</span>
          </h2>
          <ul>
            {pending.map((user) => (
              <li key={user.id} className="border-b border-(--border) py-3.5">
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    void patchUser(user, {
                      approvalStatus: "approved",
                      role: form.get("role") as Role,
                      departmentId: (form.get("departmentId") as string) || null,
                    });
                  }}
                  className="grid items-center gap-3 md:grid-cols-[minmax(0,1fr)_10rem_14rem_auto]"
                >
                  <p className="min-w-0">
                    <span className="block font-semibold">{user.name}</span>
                    <span className="block truncate text-sm text-(--text-secondary)">{user.email}</span>
                  </p>
                  <RoleSelect name="role" label={`Vai trò của ${user.name}`} defaultValue={user.role} />
                  <DepartmentSelect
                    name="departmentId"
                    label={`Phòng ban của ${user.name}`}
                    departments={departments}
                    defaultValue={user.departmentId ?? ""}
                  />
                  <div className="flex gap-2">
                    <button disabled={busy} className="btn-primary">
                      Duyệt
                    </button>
                    <button type="button" disabled={busy} onClick={() => patchUser(user, { approvalStatus: "rejected" })} className="btn-ghost">
                      Từ chối
                    </button>
                  </div>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Người dùng">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b-2 border-(--text)">
          <div role="tablist" aria-label="Lọc người dùng" className="flex gap-6 overflow-x-auto">
            {FILTERS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={filter === value}
                onClick={() => setFilter(value)}
                className="tab whitespace-nowrap"
              >
                {label} <span className="font-normal tabular-nums">{known.filter((user) => passes(user, value)).length}</span>
              </button>
            ))}
          </div>
          <label className="relative w-full pb-2 sm:w-72">
            <Search size={16} className="pointer-events-none absolute left-3 top-3 text-(--text-tertiary)" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tìm tên, email, phòng ban"
              aria-label="Tìm người dùng"
              className="field pl-9 text-sm"
            />
          </label>
        </div>
        {listed.length ? (
          <table className="register border-t-0">
            <thead className="hidden md:table-header-group">
              <tr>
                <th>Họ tên</th>
                <th className="w-44">Vai trò</th>
                <th className="w-60">Phòng ban</th>
                <th className="w-28">Tình trạng</th>
                <th className="w-52">
                  <span className="sr-only">Thao tác</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {listed.map((user) => {
                const state = STATES[stateOf(user)];
                const cell = "max-md:border-l-0 max-md:border-t-0 md:align-middle";
                return (
                  <tr key={user.id} className="max-md:grid max-md:grid-cols-2 max-md:border-b max-md:border-(--border) max-md:py-2">
                    <td className="align-middle max-md:col-span-2 max-md:border-t-0">
                      <span className="block font-semibold">{user.name}</span>
                      <span className="block break-all text-sm text-(--text-secondary)">{user.email}</span>
                    </td>
                    <td className={cell}>
                      <RoleSelect
                        label={`Vai trò của ${user.name}`}
                        value={user.role}
                        disabled={busy || user.approvalStatus !== "approved"}
                        onChange={(event) => patchUser(user, { role: event.target.value as Role })}
                      />
                    </td>
                    <td className={cell}>
                      <DepartmentSelect
                        label={`Phòng ban của ${user.name}`}
                        departments={departments}
                        value={user.departmentId ?? ""}
                        disabled={busy || user.approvalStatus !== "approved"}
                        onChange={(event) => patchUser(user, { departmentId: event.target.value || null })}
                      />
                    </td>
                    <td className={`${cell} text-sm font-semibold ${state.colour}`}>{state.label}</td>
                    <td className={`${cell} text-sm`}>
                      <span className="flex flex-wrap gap-x-4 gap-y-1">
                        {user.approvalStatus === "rejected" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => patchUser(user, { approvalStatus: "approved" })}
                            className="text-(--accent) hover:underline disabled:opacity-50"
                          >
                            Duyệt lại
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (window.confirm(`Đặt lại mật khẩu của ${user.name}? Mật khẩu cũ sẽ không dùng được nữa.`)) {
                                  void patchUser(user, { resetPassword: true });
                                }
                              }}
                              className="text-(--accent) hover:underline disabled:opacity-50"
                            >
                              Đặt lại mật khẩu
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => patchUser(user, { active: !user.active })}
                              className={`${user.active ? "text-(--danger)" : "text-(--accent)"} hover:underline disabled:opacity-50`}
                            >
                              {user.active ? "Khóa" : "Mở khóa"}
                            </button>
                          </>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <p className="py-8 text-(--text-secondary)">Không có người dùng nào khớp.</p>
        )}
      </section>

      <div className="mt-14 grid gap-x-14 gap-y-10 lg:grid-cols-2">
        <section aria-labelledby="departments-title">
          <h2 id="departments-title" className="border-b-2 border-(--text) pb-2 text-lg font-semibold">
            Phòng ban
          </h2>
          <ul>
            {departments.map((department) => (
              <li key={department.id} className="flex items-center gap-3 border-b border-(--border) py-2.5">
                <span aria-hidden className="file-mark" style={fileStyle(department.id)} />
                <span className="flex-1">{department.name}</span>
                <span className="text-sm tabular-nums text-(--text-secondary)">
                  {known.filter((user) => user.departmentId === department.id).length} người
                </span>
              </li>
            ))}
          </ul>
          <form onSubmit={createDepartment} className="mt-4 flex gap-2">
            <input name="name" required maxLength={120} placeholder="Tên phòng ban mới" aria-label="Tên phòng ban mới" className="field" />
            <button disabled={busy} className="btn-ghost">
              Thêm
            </button>
          </form>
        </section>

        <section aria-labelledby="ai-title">
          <h2 id="ai-title" className="border-b-2 border-(--text) pb-2 text-lg font-semibold">
            Mô hình AI
          </h2>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-1.5 py-3">
            <dt className="text-(--text-secondary)">Nơi chạy</dt>
            <dd>{ai.provider === "local" ? "Máy chủ nội bộ (Ollama)" : "Đám mây (Gemini)"}</dd>
            <dt className="text-(--text-secondary)">Trả lời</dt>
            <dd className="break-all">{ai.chatModel}</dd>
            <dt className="text-(--text-secondary)">Tìm kiếm</dt>
            <dd className="break-all">{ai.embeddingModel}</dd>
          </dl>
          <p className={ai.staleDocuments ? "border-l-4 border-(--warning) bg-(--warning-light) px-4 py-2.5" : "text-sm text-(--text-secondary)"}>
            {ai.staleDocuments
              ? `${ai.staleDocuments} tài liệu còn theo mô hình cũ nên có thể không được tìm thấy. Hãy xử lý lại các tài liệu này.`
              : "Mọi tài liệu đã theo mô hình hiện tại. Đổi nơi chạy bằng biến LLM_PROVIDER trong tệp .env."}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {ai.staleDocuments ? (
              <button type="button" disabled={busy} onClick={() => reprocess("stale")} className="btn-primary">
                <RefreshCw size={16} /> Xử lý lại {ai.staleDocuments} tài liệu
              </button>
            ) : null}
            <button type="button" disabled={busy} onClick={() => reprocess("all")} className="btn-ghost">
              <RefreshCw size={16} /> Xử lý lại tất cả
            </button>
          </div>
        </section>
      </div>

      {open === "user" ? (
        <Modal
          title="Thêm người dùng"
          onClose={() => setOpen(null)}
          keep
          footer={
            <button form="create-user" disabled={busy} className="btn-primary">
              Tạo tài khoản
            </button>
          }
        >
          {alert}
          <form id="create-user" onSubmit={createUser} className="grid gap-4 sm:grid-cols-2">
            <Labelled label="Họ tên">
              <input name="name" required maxLength={120} autoFocus className="field font-normal" />
            </Labelled>
            <Labelled label="Email">
              <input name="email" type="email" required className="field font-normal" />
            </Labelled>
            <Labelled label="Vai trò">
              <RoleSelect name="role" label="Vai trò" defaultValue="employee" />
            </Labelled>
            <Labelled label="Phòng ban">
              <DepartmentSelect name="departmentId" label="Phòng ban" departments={departments} />
            </Labelled>
            <Labelled label="Đăng nhập bằng">
              <select
                name="loginMethod"
                value={withPassword ? "password" : "google"}
                onChange={(event) => setWithPassword(event.target.value === "password")}
                className="field py-1.5 text-sm font-normal"
              >
                <option value="google">Tài khoản Google</option>
                <option value="password">Email và mật khẩu</option>
              </select>
            </Labelled>
            {withPassword ? (
              <Labelled label="Mật khẩu tạm">
                <input
                  name="password"
                  minLength={8}
                  maxLength={72}
                  autoComplete="off"
                  placeholder="Để trống để máy tự tạo"
                  className="field py-1.5 text-sm font-normal"
                />
              </Labelled>
            ) : (
              <p className="self-end text-sm text-(--text-secondary)">Email phải trùng với email Google của người đó.</p>
            )}
          </form>
        </Modal>
      ) : null}

      {open === "roster" ? (
        <Modal
          title="Nhập người dùng từ danh sách"
          wide
          keep
          onClose={() => setOpen(null)}
          footer={
            <button
              type="button"
              disabled={busy || !roster?.ready}
              onClick={() => roster && importRoster(roster.file, true)}
              className="btn-primary"
            >
              {roster?.ready ? `Tạo ${roster.ready} tài khoản` : "Tạo tài khoản"}
            </button>
          }
        >
          {alert}
          <p>
            Tệp CSV có dòng đầu là <code>name,email,role,department</code>. Hai cột cuối có thể bỏ trống. Mọi người trong danh sách đăng
            nhập bằng Google.{" "}
            <a
              download="danh-sach-nguoi-dung.csv"
              href={`data:text/csv;charset=utf-8,${encodeURIComponent("name,email,role,department\n")}`}
              className="text-(--accent) hover:underline"
            >
              Tải tệp mẫu
            </a>
          </p>
          <label className="btn-ghost relative mt-4 has-focus-visible:outline-2 has-focus-visible:outline-(--accent)">
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // The same file can be chosen again after it was corrected.
                event.target.value = "";
                if (file) void importRoster(file, false);
              }}
            />
            {roster ? "Chọn tệp khác" : "Chọn tệp CSV"}
          </label>
          {roster ? (
            <>
              <p className="mb-3 mt-5">
                <b>{roster.file.name}</b>: tạo được {roster.ready} trong {roster.rows.length} người.
                {roster.ready < roster.rows.length ? " Các dòng còn lại sẽ được bỏ qua." : ""}
              </p>
              <div className="overflow-x-auto">
                <table className="register text-sm">
                  <thead>
                    <tr>
                      <th>Dòng</th>
                      <th>Họ tên</th>
                      <th>Email</th>
                      <th>Vai trò</th>
                      <th>Kết quả</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roster.rows.map((row) => (
                      <tr key={row.line}>
                        <td className="tabular-nums">{row.line}</td>
                        <td>{row.name}</td>
                        <td className="break-all">{row.email}</td>
                        <td>{ROLES[row.role]}</td>
                        <td className={row.status === "ready" ? "text-(--success)" : "text-(--danger)"}>{row.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </Modal>
      ) : null}
    </div>
  );
}
