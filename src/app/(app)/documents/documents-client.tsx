"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FileText,
  LoaderCircle,
  Search,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import type { GraphState } from "@/lib/graph/document-state";
import { DriveImportButton } from "./drive-import-button";

type SourceRow = {
  id: string;
  title: string;
  status: string;
  mimeType: string;
  pageCount: number | null;
  chunkCount: number | null;
  errorMessage: string | null;
  graphState: GraphState;
  createdAt: string;
  departmentName: string | null;
  uploaderId: string | null;
  uploaderName: string | null;
};

type Dept = { id: string; name: string };

type UserSession = {
  id: string;
  role: "admin" | "manager" | "employee" | "guest";
  name: string;
  departmentId: string | null;
};

const statusLabel: Record<string, string> = {
  queued: "Trong hàng đợi",
  processing: "Đang xử lý",
  vector_ready: "Vector sẵn sàng",
  graph_ready: "Graph sẵn sàng",
  completed: "Hoàn tất",
  failed: "Lỗi",
};

const PAGE_SIZE = 20;
type StatusFilter = "all" | "active" | "completed" | "failed";

const isActive = (source: SourceRow) =>
  ["queued", "processing", "vector_ready", "graph_ready"].includes(source.status);
/** Searchable, but its knowledge graph is missing or incomplete. */
const hasGraphProblem = (source: SourceRow) => source.status === "completed" && source.graphState !== null;
const needsAttention = (source: SourceRow) => source.status === "failed" || hasGraphProblem(source);

function statusStyle(status: string) {
  if (status === "completed") {
    return "bg-(--success-light) text-(--success) ring-(--success)/15";
  }
  if (status === "failed") return "bg-(--danger-light) text-(--danger) ring-(--danger)/15";
  if (status === "queued" || status === "processing") {
    return "bg-(--warning-light) text-(--warning) ring-(--warning)/15";
  }
  return "bg-(--info-light) text-(--info) ring-(--info)/15";
}

export default function DocumentsPage({
  googleDriveConfig,
}: {
  googleDriveConfig: {
    clientId: string;
    apiKey: string;
    appId: string;
  } | null;
}) {
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [departments, setDepartments] = useState<Dept[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [currentUser, setCurrentUser] = useState<UserSession | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedFileName, setSelectedFileName] = useState("");
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  async function load() {
    try {
      const response = await fetch("/api/documents");
      const docs = await response.json();
      if (!response.ok) {
        throw new Error(docs.error ?? "Không tải được dữ liệu tài liệu.");
      }
      setSources(docs.sources ?? []);
      setDepartments(docs.departments ?? []);
      setCurrentUser(docs.user ?? null);
      setDepartmentId((current) => current || docs.user?.departmentId || docs.departments?.[0]?.id || "");
      setLoadError("");
    } catch (error) {
      setLoadError(
        error instanceof Error
          ? error.message
          : "Không tải được dữ liệu tài liệu.",
      );
    } finally {
      setInitialLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Follow documents while they are being processed. A page left open must not keep
  // asking: the hosted database only stops using its free hours when nobody does.
  const processing = sources.some(isActive);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void load();
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = processing ? setInterval(refresh, 4000) : undefined;
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
    };
  }, [processing]);

  const counts = useMemo(() => {
    return sources.reduce<Record<string, number>>((acc, row) => {
      acc[row.status] = (acc[row.status] ?? 0) + 1;
      return acc;
    }, {});
  }, [sources]);

  const filteredSources = useMemo(() => {
    const q = searchQuery.toLowerCase();
    return sources.filter((source) => {
      const matchesQuery =
        !q ||
        source.title.toLowerCase().includes(q) ||
        source.departmentName?.toLowerCase().includes(q) ||
        source.uploaderName?.toLowerCase().includes(q);
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active" && isActive(source)) ||
        (statusFilter === "failed" && needsAttention(source)) ||
        source.status === statusFilter;
      return matchesQuery && matchesStatus;
    });
  }, [sources, searchQuery, statusFilter]);

  const paginatedSources = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredSources.slice(start, start + PAGE_SIZE);
  }, [filteredSources, currentPage]);

  const totalPages = Math.ceil(filteredSources.length / PAGE_SIZE);
  const errorDocuments = sources.filter((s) => s.status === "failed");

  const canUpload = currentUser && currentUser.role !== "guest";
  const isAdmin = currentUser?.role === "admin";

  const canDeleteSelected = useMemo(() => {
    if (!currentUser || selectedIds.size === 0) return false;
    if (isAdmin) return true;
    return [...selectedIds].every((id) => {
      const doc = sources.find((s) => s.id === id);
      return doc && doc.uploaderId === currentUser.id;
    });
  }, [selectedIds, sources, currentUser, isAdmin]);

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds((previous) => {
        const next = new Set(previous);
        for (const source of paginatedSources) next.delete(source.id);
        return next;
      });
    } else {
      setSelectedIds((previous) => {
        const next = new Set(previous);
        for (const source of paginatedSources) next.add(source.id);
        return next;
      });
    }
  };

  const isAllSelected =
    paginatedSources.length > 0 &&
    paginatedSources.every((source) => selectedIds.has(source.id));

  function formatTimeAgo(dateString: string) {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Vừa xong";
    if (diffMins < 60) return `${diffMins} phút trước`;
    if (diffHours < 24) return `${diffHours} giờ trước`;
    if (diffDays < 7) return `${diffDays} ngày trước`;

    return date.toLocaleDateString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }

  async function onUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const fileInput = formEl.elements.namedItem("file") as HTMLInputElement;
    if (!fileInput.files?.[0]) return;
    const data = new FormData();
    data.set("file", fileInput.files[0]);
    data.set("departmentId", departmentId);
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/documents", { method: "POST", body: data });
      const json = await res.json();
      if (!res.ok) {
        setMessage(json.error ?? "Tải tài liệu lên thất bại.");
        return;
      }
      setMessage(`Đã thêm vào hàng đợi xử lý (${json.elapsedMs} ms).`);
      formEl.reset();
      setSelectedFileName("");
      await load();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Tải tài liệu lên thất bại.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string, title: string) {
    if (!confirm(`Xác nhận xóa tài liệu "${title}"?\n\nHành động này không thể hoàn tác.`)) {
      return;
    }
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/documents/${id}`, { method: "DELETE" });
    const json = await res.json();
    setBusy(false);
    if (!res.ok) {
      setMessage(json.error ?? "Xóa thất bại");
      return;
    }
    setMessage(`Đã xóa "${title}"`);
    load();
  }

  /** Returns how many could not be deleted (refused by the server, or no connection). */
  async function deleteDocuments(ids: string[]) {
    const results = await Promise.allSettled(ids.map((id) => fetch(`/api/documents/${id}`, { method: "DELETE" })));
    return results.filter((r) => r.status === "rejected" || !r.value.ok).length;
  }

  async function onDeleteAllErrors() {
    if (errorDocuments.length === 0) return;

    if (!confirm(`Xác nhận xóa ${errorDocuments.length} tài liệu lỗi?\n\nHành động này không thể hoàn tác.`)) {
      return;
    }

    setBusy(true);
    setMessage("");

    const failed = await deleteDocuments(errorDocuments.map((doc) => doc.id));
    setBusy(false);

    if (failed > 0) {
      setMessage(`Đã xóa ${errorDocuments.length - failed}/${errorDocuments.length} tài liệu lỗi. ${failed} thất bại.`);
    } else {
      setMessage(`Đã xóa ${errorDocuments.length} tài liệu lỗi thành công.`);
    }

    load();
  }

  async function onDeleteSelected() {
    if (selectedIds.size === 0) return;

    if (!confirm(`Xác nhận xóa ${selectedIds.size} tài liệu đã chọn?\n\nHành động này không thể hoàn tác.`)) {
      return;
    }

    setBusy(true);
    setMessage("");

    const failed = await deleteDocuments([...selectedIds]);
    setBusy(false);
    setSelectedIds(new Set());

    if (failed > 0) {
      setMessage(`Đã xóa ${selectedIds.size - failed}/${selectedIds.size} tài liệu. ${failed} thất bại.`);
    } else {
      setMessage(`Đã xóa ${selectedIds.size} tài liệu thành công.`);
    }

    load();
  }

  const activeDocuments = sources.filter(isActive).length;
  const attentionDocuments = sources.filter(needsAttention).length;

  const filters: { id: StatusFilter; label: string; count: number }[] = [
    { id: "all", label: "Tất cả", count: sources.length },
    { id: "active", label: "Đang xử lý", count: activeDocuments },
    { id: "completed", label: "Hoàn tất", count: counts.completed ?? 0 },
    { id: "failed", label: "Cần chú ý", count: attentionDocuments },
  ];

  if (initialLoading) {
    return (
      <div
        aria-busy="true"
        aria-label="Đang tải thư viện tài liệu"
        className="mx-auto max-w-360 space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10"
      >
        <div className="space-y-3">
          <div className="h-3 w-36 skeleton rounded" />
          <div className="h-10 w-48 skeleton rounded" />
          <div className="h-4 w-80 max-w-full skeleton rounded" />
        </div>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <div
              key={index}
              className="rounded-2xl border border-(--line) bg-(--bg-elev) p-5"
            >
              <div className="h-4 w-28 skeleton rounded" />
              <div className="mt-3 h-9 w-14 skeleton rounded" />
              <div className="mt-3 h-3 w-36 skeleton rounded" />
            </div>
          ))}
        </div>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,0.8fr)]">
          <div className="h-64 skeleton rounded-2xl border border-(--line) bg-(--bg-elev)" />
          <div className="h-64 skeleton rounded-2xl bg-[var(--surface-elevated)]" />
        </div>
        <div className="h-80 skeleton rounded-2xl border border-(--line) bg-(--bg-elev)" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-360 px-4 py-7 sm:px-7 lg:px-10 lg:py-10">
      <header className="mb-8 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-(--accent)">
            Knowledge library
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
            Tài liệu
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-(--muted)">
            Tập trung tài liệu doanh nghiệp, theo dõi quá trình xử lý và tìm
            nhanh nội dung bạn cần.
          </p>
        </div>
        <div className="flex items-center gap-2 text-sm text-(--muted)">
          <span className="inline-flex h-2 w-2 rounded-full bg-(--success)" />
          Cập nhật tự động
        </div>
      </header>

      <section
        aria-label="Thống kê tài liệu"
        className="mb-8 grid grid-cols-2 gap-3 xl:grid-cols-4"
      >
        {[
          {
            label: "Tổng tài liệu",
            value: sources.length,
            icon: FileText,
            detail: "Trong phạm vi của bạn",
            tone: "text-[var(--accent)] bg-gradient-to-br from-[var(--accent)]/10 to-[var(--surface)] border-2 border-[var(--accent)]/30",
          },
          {
            label: "Đang xử lý",
            value: activeDocuments,
            icon: LoaderCircle,
            detail: "Được cập nhật tự động",
            tone: "text-(--warning) bg-(--warning-light)",
          },
          {
            label: "Hoàn tất",
            value: counts.completed ?? 0,
            icon: CheckSquare,
            detail: "Sẵn sàng để tra cứu",
            tone: "text-[var(--success)] bg-[var(--success-light)]",
          },
          {
            label: "Cần chú ý",
            value: attentionDocuments,
            icon: AlertCircle,
            detail: "Xử lý lỗi hoặc đồ thị chưa đầy đủ",
            tone: "text-(--danger) bg-(--danger-light)",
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

      {canUpload ? (
        <section className="mb-9 grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,0.8fr)]">
          <form
            onSubmit={onUpload}
            className="rounded-2xl border border-(--line) bg-(--bg-elev) p-5 sm:p-6"
          >
            <div className="mb-5 flex items-start gap-3">
              <span className="rounded-xl bg-(--accent-light) p-2.5 text-(--accent)">
                <Upload size={19} />
              </span>
              <div>
                <h2 className="font-semibold">Thêm tài liệu</h2>
                <p className="mt-1 text-sm text-(--muted)">
                  Tải lên PDF, DOCX, Markdown hoặc TXT để đưa vào kho tri thức.
                </p>
              </div>
            </div>
            <input
              id="document-file"
              name="file"
              type="file"
              accept=".pdf,.docx,.md,.txt"
              required
              className="sr-only"
              onChange={(event) =>
                setSelectedFileName(event.target.files?.[0]?.name ?? "")
              }
            />
            <label
              htmlFor="document-file"
              className="flex min-h-24 cursor-pointer items-center gap-4 rounded-xl border border-dashed border-(--text-tertiary) bg-(--input-bg) px-4 py-4 transition hover:border-(--accent) hover:bg-(--surface) focus-within:ring-2 focus-within:ring-(--accent)"
            >
              <span className="rounded-lg bg-(--surface-elevated) p-2.5 text-(--accent) shadow-sm">
                <FileText size={20} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {selectedFileName || "Chọn tệp từ thiết bị"}
                </span>
                <span className="mt-1 block text-xs text-(--muted)">
                  PDF · DOCX · MD · TXT
                </span>
              </span>
              <span className="shrink-0 rounded-lg border border-(--line) bg-(--surface-elevated) px-3 py-2 text-xs font-medium">
                Duyệt tệp
              </span>
            </label>
            <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
              <label className="sr-only" htmlFor="document-department">
                Phòng ban
              </label>
              <select
                id="document-department"
                className="min-h-10 flex-1 rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm outline-none focus:border-(--accent)"
                value={departmentId}
                onChange={(event) => setDepartmentId(event.target.value)}
              >
                {departments.length === 0 ? (
                  <option value="">Chỉ mình tôi và quản trị viên (chưa có phòng ban)</option>
                ) : null}
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </select>
              <button
                disabled={busy}
                className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-(--accent) px-4 text-sm font-medium text-(--accent-fg) transition hover:bg-(--accent-hover) disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? (
                  <LoaderCircle className="animate-spin" size={16} />
                ) : (
                  <Upload size={16} />
                )}
                {busy ? "Đang tải lên..." : "Tải lên tài liệu"}
              </button>
            </div>
          </form>

          <div className="flex flex-col justify-between rounded-2xl border-2 border-[var(--accent)]/30 bg-gradient-to-br from-[var(--accent)]/5 to-[var(--surface-elevated)] p-5 text-[var(--text)] shadow-lg sm:p-6">
            <div>
              <span className="inline-flex rounded-xl bg-[var(--accent)]/15 p-2.5 text-[var(--accent)]">
                <FileText size={19} />
              </span>
              <h2 className="mt-4 font-semibold text-[var(--accent)]">Đã có tài liệu trên Drive?</h2>
              <p className="mt-2 text-sm leading-6 text-[var(--text-secondary)]">
                Chọn tài liệu trực tiếp từ Google Drive. Tệp được sao chép vào
                kho này và xử lý như tệp tải lên.
              </p>
            </div>
            {googleDriveConfig ? (
              <div className="mt-5">
                <DriveImportButton
                  clientId={googleDriveConfig.clientId}
                  apiKey={googleDriveConfig.apiKey}
                  appId={googleDriveConfig.appId}
                  departmentId={departmentId}
                  disabled={busy}
                  onMessage={setMessage}
                  onImported={load}
                />
              </div>
            ) : (
              <p className="mt-5 rounded-lg bg-(--hover-bg) px-3 py-2 text-xs text-[var(--text-secondary)]">
                Tích hợp Drive chưa được cấu hình.
              </p>
            )}
          </div>
        </section>
      ) : (
        <div className="mb-8 flex items-start gap-3 rounded-xl border border-(--warning)/40 bg-(--warning-light) p-4 text-sm text-(--warning)">
          <AlertCircle className="mt-0.5 shrink-0" size={18} />
          <p>Tài khoản khách chỉ có thể xem tài liệu, không thể tải lên.</p>
        </div>
      )}

      {loadError ? (
        <div
          role="alert"
          className="mb-6 flex items-start gap-3 rounded-xl border border-(--danger)/40 bg-(--danger-light) px-4 py-3 text-sm text-(--danger)"
        >
          <AlertCircle className="mt-0.5 shrink-0" size={17} />
          {loadError}
        </div>
      ) : null}
      {message ? (
        <div
          role="status"
          className="mb-6 rounded-xl border border-(--line) bg-(--surface-elevated) px-4 py-3 text-sm"
        >
          {message}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
        <div className="border-b border-(--line) px-4 py-5 sm:px-6">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="font-semibold">Thư viện tài liệu</h2>
              <p className="mt-1 text-sm text-(--muted)">
                Tìm kiếm, theo dõi trạng thái và quản lý tài liệu.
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
                aria-label="Tìm kiếm tài liệu"
                placeholder="Tìm theo tên, phòng ban, người tải..."
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  setCurrentPage(1);
                }}
                className="min-h-10 w-full rounded-lg border border-(--border) bg-(--surface-elevated) pl-10 pr-3 text-sm outline-none transition placeholder:text-(--text-tertiary) focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
              />
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={statusFilter === filter.id}
                onClick={() => {
                  setStatusFilter(filter.id);
                  setCurrentPage(1);
                }}
                className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  statusFilter === filter.id
                    ? "border-[var(--text)] bg-[var(--text)] text-[var(--bg)]"
                    : "border-(--line) bg-(--surface-elevated) text-(--muted) hover:border-(--text-tertiary) hover:text-(--ink)"
                }`}
              >
                {filter.label}
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    statusFilter === filter.id
                      ? "bg-(--surface-elevated)/15 text-(--accent-fg)"
                      : "bg-(--surface) text-(--muted)"
                  }`}
                >
                  {filter.count}
                </span>
              </button>
            ))}
            {isAdmin && errorDocuments.length > 0 ? (
              <button
                type="button"
                onClick={onDeleteAllErrors}
                disabled={busy}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-(--danger) transition hover:bg-(--danger-light) disabled:opacity-50"
              >
                <Trash2 size={14} />
                Xóa tài liệu lỗi
              </button>
            ) : null}
          </div>
        </div>

        {selectedIds.size > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--line) bg-(--surface) px-4 py-3 sm:px-6">
            <p className="text-sm font-medium">
              Đã chọn {selectedIds.size} tài liệu
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-xs font-medium text-(--muted) underline underline-offset-2"
              >
                Bỏ chọn
              </button>
              {canDeleteSelected ? (
                <button
                  type="button"
                  onClick={onDeleteSelected}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-(--danger) px-3 py-2 text-xs font-medium text-(--accent-fg) hover:opacity-90 disabled:opacity-50"
                >
                  <Trash2 size={14} />
                  Xóa đã chọn
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {paginatedSources.length > 0 ? (
          <>
            <div className="overflow-x-auto">
              <div className="min-w-200">
                <div className="grid grid-cols-[44px_minmax(220px,2fr)_minmax(120px,1fr)_minmax(150px,1.1fr)_80px_minmax(110px,.8fr)_44px] items-center gap-3 border-b border-(--line) bg-(--hover-bg) px-4 py-3 text-[10px] font-semibold uppercase tracking-[0.12em] text-(--muted) sm:px-6">
                  <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-black/5"
                    aria-label={isAllSelected ? "Bỏ chọn trang" : "Chọn trang"}
                    title={isAllSelected ? "Bỏ chọn trang" : "Chọn trang"}
                  >
                    {isAllSelected ? (
                      <CheckSquare size={17} />
                    ) : (
                      <Square size={17} />
                    )}
                  </button>
                  <span>Tài liệu</span>
                  <span>Phòng ban</span>
                  <span>Trạng thái</span>
                  <span>Chunks</span>
                  <span>Người tải · Thời gian</span>
                  <span />
                </div>
                {paginatedSources.map((source) => {
                  const StatusIcon =
                    source.status === "failed"
                      ? AlertCircle
                      : source.status === "completed"
                        ? CheckSquare
                        : source.status === "queued" ||
                            source.status === "processing"
                          ? Clock3
                          : FileText;
                  return (
                    <div
                      key={source.id}
                      className="grid grid-cols-[44px_minmax(220px,2fr)_minmax(120px,1fr)_minmax(150px,1.1fr)_80px_minmax(110px,.8fr)_44px] items-center gap-3 border-b border-(--line) px-4 py-3.5 transition last:border-b-0 hover:bg-(--hover-bg) sm:px-6"
                    >
                      <button
                        type="button"
                        onClick={() => toggleSelection(source.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-black/5"
                        aria-label={
                          selectedIds.has(source.id)
                            ? `Bỏ chọn ${source.title}`
                            : `Chọn ${source.title}`
                        }
                      >
                        {selectedIds.has(source.id) ? (
                          <CheckSquare
                            size={17}
                            className="text-(--accent)"
                          />
                        ) : (
                          <Square size={17} className="text-(--text-tertiary)" />
                        )}
                      </button>
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="hidden rounded-lg bg-(--surface) p-2 text-(--muted) sm:block">
                          <FileText size={17} />
                        </span>
                        <div className="min-w-0">
                          <a
                            className="block truncate text-sm font-medium hover:text-(--accent) hover:underline"
                            href={`/documents/${source.id}`}
                            title={source.title}
                          >
                            {source.title}
                          </a>
                          <p className="mt-1 text-xs text-(--muted)">
                            {source.mimeType.replace("application/", "").replace("text/", "").toUpperCase()}
                            {source.pageCount ? ` · ${source.pageCount} trang` : ""}
                          </p>
                        </div>
                      </div>
                      <span className="truncate text-sm text-(--muted)">
                        {source.departmentName ?? "Chưa phân loại"}
                      </span>
                      <div className="min-w-0">
                        <span
                          className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${statusStyle(source.status)}`}
                          title={source.errorMessage ?? undefined}
                        >
                          <StatusIcon size={13} />
                          <span className="truncate">
                            {statusLabel[source.status] ?? source.status}
                          </span>
                        </span>
                        {hasGraphProblem(source) ? (
                          <span
                            className="mt-1 flex w-fit items-center gap-1.5 rounded-full bg-(--warning-light) px-2.5 py-1 text-xs font-medium text-(--warning) ring-1 ring-inset ring-(--warning)/15"
                            title="Vẫn tìm kiếm và hỏi đáp được, nhưng đồ thị tri thức của tài liệu này chưa đầy đủ. Mở tài liệu để xử lý lại."
                          >
                            <AlertCircle size={13} />
                            {source.graphState === "failed" ? "Đồ thị lỗi" : "Đồ thị thiếu"}
                          </span>
                        ) : null}
                        {source.errorMessage ? (
                          <p
                            className="mt-1 max-w-45 truncate text-xs text-(--danger)"
                            title={source.errorMessage}
                          >
                            {source.errorMessage}
                          </p>
                        ) : null}
                      </div>
                      <span className="text-sm tabular-nums text-(--muted)">
                        {source.chunkCount ?? 0}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium">
                          {source.uploaderName ?? "—"}
                        </p>
                        <p
                          className="mt-1 truncate text-xs text-(--muted)"
                          title={new Date(source.createdAt).toLocaleString("vi-VN")}
                        >
                          {formatTimeAgo(source.createdAt)}
                        </p>
                      </div>
                      <div className="flex justify-end">
                        {isAdmin || source.uploaderId === currentUser?.id ? (
                          <button
                            type="button"
                            onClick={() => onDelete(source.id, source.title)}
                            disabled={busy}
                            aria-label={`Xóa ${source.title}`}
                            title="Xóa tài liệu"
                            className="rounded-lg p-2 text-(--muted) transition hover:bg-(--danger-light) hover:text-(--danger) disabled:opacity-50"
                          >
                            <Trash2 size={16} />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <footer className="flex flex-col gap-3 border-t border-(--line) px-4 py-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:px-6">
              <p className="text-xs text-(--muted)">
                Hiển thị {(currentPage - 1) * PAGE_SIZE + 1}–
                {Math.min(currentPage * PAGE_SIZE, filteredSources.length)} trên{" "}
                {filteredSources.length} tài liệu
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                  disabled={currentPage === 1}
                  aria-label="Trang trước"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-(--line) bg-(--surface-elevated) disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft size={17} />
                </button>
                <span className="min-w-20 text-center text-xs text-(--muted)">
                  Trang {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setCurrentPage((page) => Math.min(totalPages, page + 1))
                  }
                  disabled={currentPage === totalPages}
                  aria-label="Trang sau"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-(--line) bg-(--surface-elevated) disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </footer>
          </>
        ) : (
          <div className="flex min-h-64 flex-col items-center justify-center px-6 py-12 text-center">
            <span className="rounded-2xl bg-(--surface) p-4 text-(--muted)">
              <FileText size={24} />
            </span>
            <h3 className="mt-4 font-semibold">
              {sources.length === 0
                ? "Kho tài liệu đang trống"
                : "Không tìm thấy tài liệu"}
            </h3>
            <p className="mt-2 max-w-sm text-sm leading-6 text-(--muted)">
              {sources.length === 0
                ? "Tải lên tài liệu đầu tiên hoặc chọn tệp từ Google Drive để bắt đầu xây dựng kho tri thức."
                : "Thử đổi từ khóa tìm kiếm hoặc chọn trạng thái khác."}
            </p>
            {sources.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                  setCurrentPage(1);
                }}
                className="mt-4 text-sm font-medium text-(--accent) underline underline-offset-4"
              >
                Xóa bộ lọc
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
