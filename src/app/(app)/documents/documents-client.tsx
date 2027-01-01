"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, LoaderCircle, Plus, Search, Trash2, X } from "lucide-react";
import { DocTitle, FileMark } from "@/components/doc-title";
import { Shelf } from "@/components/shelf";
import type { GraphState } from "@/lib/graph/document-state";
import { compareQuestion, groupVersions, shelve } from "@/lib/library";
import { fold } from "@/lib/utils";
import { DriveImportButton } from "./drive-import-button";
import DocumentsLoading from "./loading";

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
  departmentId: string | null;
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
  queued: "Chờ xử lý",
  processing: "Đang đọc văn bản",
  vector_ready: "Hỏi đáp được, đang dựng đồ thị",
  graph_ready: "Hỏi đáp được, sắp xong",
  completed: "Dùng được",
  failed: "Lỗi",
};

const PAGE_SIZE = 20;
/** Documents shown of each box file while the whole shelf is open. */
const FEW = 8;
type StatusFilter = "all" | "active" | "completed" | "failed";

const isActive = (source: SourceRow) =>
  ["queued", "processing", "vector_ready", "graph_ready"].includes(source.status);
/** Searchable, but its knowledge graph is missing or incomplete. */
const hasGraphProblem = (source: SourceRow) => source.status === "completed" && source.graphState !== null;
const needsAttention = (source: SourceRow) => source.status === "failed" || hasGraphProblem(source);

const GRAPH_PROBLEM =
  "Vẫn tìm kiếm và hỏi đáp được, nhưng đồ thị tri thức của tài liệu này chưa đầy đủ. Mở tài liệu để xử lý lại.";

function formatTimeAgo(dateString: string) {
  const date = new Date(dateString);
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "Vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} giờ trước`;
  if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / 60 / 24)} ngày trước`;
  return date.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** The state of a document that is not simply ready, after its label. */
function StateMark({ source }: { source: SourceRow }) {
  if (isActive(source)) {
    return <LoaderCircle size={14} className="animate-spin" aria-label={statusLabel[source.status]} />;
  }
  if (!needsAttention(source)) return null;
  const label = source.status === "failed" ? "Lỗi xử lý" : "Đồ thị chưa đầy đủ";
  return <span title={label} role="img" aria-label={label} className="h-2 w-2 rounded-full bg-(--danger)" />;
}

/** One row per document, with its versions next to each other. */
function ByDocument({ rows, few, onShowAll }: { rows: SourceRow[]; few: boolean; onShowAll: () => void }) {
  const documents = groupVersions(rows);
  return (
    <>
      <ul>
        {documents.slice(0, few ? FEW : undefined).map((group) => {
          const { key, name, versions } = group;
          const question = compareQuestion(group);
          return (
            <li
              key={key}
              className="grid gap-x-6 gap-y-2 border-b border-(--border) py-3 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)_7.5rem] md:items-center"
            >
              {versions.length === 1 ? (
                <Link href={`/documents/${versions[0].row.id}`} className="hover:text-(--accent) hover:underline">
                  {name}
                </Link>
              ) : (
                <span>{name}</span>
              )}
              <span className="flex flex-wrap gap-1.5">
                {versions.map(({ unit, row }) => (
                  <Link key={row.id} href={`/documents/${row.id}`} className="unit-tag min-h-8" title={row.title}>
                    {unit || "Mở văn bản"}
                    <StateMark source={row} />
                  </Link>
                ))}
              </span>
              {question ? (
                <Link
                  href={`/chat?q=${encodeURIComponent(question)}`}
                  title={question}
                  className="justify-self-start text-sm text-(--accent) hover:underline md:justify-self-end"
                >
                  So sánh các bản
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>
      {few && documents.length > FEW ? (
        <button type="button" onClick={onShowAll} className="mt-3 text-sm text-(--accent) hover:underline">
          Xem đủ {documents.length} văn bản
        </button>
      ) : null}
    </>
  );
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
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedFileName, setSelectedFileName] = useState("");
  const [adding, setAdding] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // What is shown stands in the address, so that Back returns to it and the home page can link to it.
  const params = useSearchParams();
  const [searchQuery, setSearchQuery] = useState(params.get("q") ?? "");
  const file = params.get("file");
  const statusFilter = (params.get("status") ?? "all") as StatusFilter;
  const byFile = params.get("view") === "files" || statusFilter !== "all";
  function show(changes: Record<string, string | null>) {
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    window.history.replaceState(null, "", `/documents${String(next) && `?${next}`}`);
    setCurrentPage(1);
  }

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

  const { files, fileOf } = useMemo(() => shelve(sources), [sources]);
  const listed = useMemo(() => {
    const query = fold(searchQuery.trim());
    return sources.filter(
      (source) =>
        (!file || fileOf(source) === file) &&
        (!query ||
          [source.title, source.departmentName, source.uploaderName].some((text) => text && fold(text).includes(query))),
    );
  }, [sources, searchQuery, file, fileOf]);

  const filters: Array<{ id: StatusFilter; label: string; rows: SourceRow[] }> = [
    { id: "all", label: "Tất cả", rows: listed },
    { id: "active", label: "Đang xử lý", rows: listed.filter(isActive) },
    { id: "completed", label: "Dùng được", rows: listed.filter((source) => source.status === "completed") },
    { id: "failed", label: "Cần chú ý", rows: listed.filter(needsAttention) },
  ];
  const filteredSources = filters.find((filter) => filter.id === statusFilter)?.rows ?? listed;
  const totalPages = Math.max(1, Math.ceil(filteredSources.length / PAGE_SIZE));
  const page = Math.min(currentPage, totalPages);
  const paginatedSources = filteredSources.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const errorDocuments = sources.filter((s) => s.status === "failed");

  const canUpload = currentUser && currentUser.role !== "guest";
  const isAdmin = currentUser?.role === "admin";
  const mayDelete = (source?: SourceRow) => isAdmin || (!!source && source.uploaderId === currentUser?.id);
  const canDeleteSelected =
    selectedIds.size > 0 && [...selectedIds].every((id) => mayDelete(sources.find((source) => source.id === id)));

  const isAllSelected =
    paginatedSources.length > 0 && paginatedSources.every((source) => selectedIds.has(source.id));
  const select = (rows: SourceRow[], on: boolean) =>
    setSelectedIds((previous) => {
      const next = new Set(previous);
      for (const row of rows) {
        if (on) next.add(row.id);
        else next.delete(row.id);
      }
      return next;
    });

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
      setMessage(`Đã nhận "${fileInput.files![0].name}" và đang xử lý. Bạn có thể rời trang này.`);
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

  if (initialLoading) return <DocumentsLoading />;

  return (
    <div className="page-pad">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-4">
        <h1 className="display-title text-[28px] sm:text-4xl">Tài liệu</h1>
        <div className="relative order-last w-full sm:order-none sm:ml-auto sm:w-80">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
            size={17}
          />
          <input
            type="search"
            aria-label="Tìm văn bản"
            placeholder="Tìm theo tên văn bản"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setCurrentPage(1);
            }}
            onBlur={() => show({ q: searchQuery.trim() || null })}
            className="field pl-9.5"
          />
        </div>
        {canUpload ? (
          <button
            type="button"
            onClick={() => setAdding(!adding)}
            aria-expanded={adding}
            className={`${adding ? "btn-ghost" : "btn-primary"} ml-auto sm:ml-0`}
          >
            {adding ? <X size={17} /> : <Plus size={17} />}
            {adding ? "Đóng" : "Thêm tài liệu"}
          </button>
        ) : (
          <p className="ml-auto text-sm text-(--text-secondary) sm:ml-0">Tài khoản khách chỉ xem được tài liệu.</p>
        )}
      </header>

      {adding && canUpload ? (
        <form onSubmit={onUpload} className="panel mt-6 p-5">
          <div className="grid gap-x-5 gap-y-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] lg:items-end">
            <div>
              <span className="mb-1.5 block text-sm font-semibold">Tệp PDF, Word (.docx), Markdown hoặc TXT</span>
              <input
                id="document-file"
                name="file"
                type="file"
                accept=".pdf,.docx,.md,.txt"
                required
                className="peer sr-only"
                onChange={(event) => setSelectedFileName(event.target.files?.[0]?.name ?? "")}
              />
              <label
                htmlFor="document-file"
                className="field flex h-10 cursor-pointer items-center gap-3 py-0 pl-1.5 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-(--accent)"
              >
                <span className="shrink-0 rounded border border-(--field-line) bg-(--surface) px-3 py-1 text-sm font-semibold">
                  Chọn tệp
                </span>
                <span className={`min-w-0 truncate ${selectedFileName ? "" : "text-(--text-tertiary)"}`}>
                  {selectedFileName || "Chưa chọn"}
                </span>
              </label>
            </div>
            <div>
              <label htmlFor="document-department" className="mb-1.5 block text-sm font-semibold">
                Phòng ban được xem
              </label>
              <select
                id="document-department"
                className="field"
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
            </div>
            <button disabled={busy} className="btn-primary">
              {busy ? <LoaderCircle className="animate-spin" size={16} /> : null}
              {busy ? "Đang tải lên…" : "Tải lên"}
            </button>
          </div>
          {googleDriveConfig ? (
            <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-(--border) pt-4 text-sm text-(--text-secondary)">
              Tệp đang ở Google Drive?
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
          ) : null}
        </form>
      ) : null}

      {loadError ? (
        <p role="alert" className="mt-6 border-2 border-(--danger) bg-(--danger-light) px-4 py-3">
          {loadError}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="mt-6 border-l-4 border-(--accent) bg-(--accent-light) px-4 py-3">
          {message}
        </p>
      ) : null}

      {files.length > 1 ? (
        <div className="mt-6">
          <Shelf files={files} selected={file} onSelect={(key) => show({ file: key === file ? null : key })} />
        </div>
      ) : null}

      <div className="mt-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b-2 border-(--text)">
        <div className="flex gap-6">
          <button type="button" className="tab" aria-pressed={!byFile} onClick={() => show({ view: null, status: null })}>
            Theo văn bản
          </button>
          <button type="button" className="tab" aria-pressed={byFile} onClick={() => show({ view: "files" })}>
            Từng tệp
          </button>
        </div>
        {file || searchQuery ? (
          <p className="pb-2 text-sm text-(--text-secondary)">
            {listed.length} trong {sources.length} văn bản{" "}
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                show({ file: null, q: null, status: null });
              }}
              className="ml-1 text-(--accent) hover:underline"
            >
              Bỏ lọc
            </button>
          </p>
        ) : null}
      </div>

      {sources.length === 0 ? (
        <p className="py-10 text-(--text-secondary)">
          Chưa có văn bản nào bạn được xem.
          {canUpload ? " Bấm “Thêm tài liệu” để tải lên văn bản đầu tiên." : ""}
        </p>
      ) : listed.length === 0 ? (
        <p className="py-10 text-(--text-secondary)">Không có văn bản nào khớp. Thử gõ ít chữ hơn, hoặc bỏ lọc.</p>
      ) : !byFile ? (
        <div className="space-y-10 pt-6">
          {files.map((box) => {
            const rows = listed.filter((source) => fileOf(source) === box.key);
            return rows.length ? (
              <section key={box.key} aria-label={box.label}>
                <h2 className="flex items-center gap-2.5 border-b border-(--text) pb-2 text-lg font-semibold">
                  <FileMark departmentId={box.departmentId} className="h-5 w-2" />
                  {box.label}
                  <span className="text-sm font-normal text-(--text-secondary)">{rows.length} văn bản</span>
                </h2>
                <ByDocument
                  rows={rows}
                  few={!file && !searchQuery.trim()}
                  onShowAll={() => {
                    show({ file: box.key });
                    document.querySelector("main")?.scrollTo({ top: 0 });
                  }}
                />
              </section>
            ) : null;
          })}
        </div>
      ) : (
        <div className="pt-4">
          <div className="flex flex-wrap items-center gap-2 pb-4">
            {filters.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={statusFilter === filter.id}
                onClick={() => show({ view: "files", status: filter.id === "all" ? null : filter.id })}
                className="unit-tag min-h-9"
              >
                {filter.label} <b>{filter.rows.length}</b>
              </button>
            ))}
            {isAdmin && errorDocuments.length > 0 ? (
              <button
                type="button"
                onClick={onDeleteAllErrors}
                disabled={busy}
                className="ml-auto inline-flex min-h-9 items-center gap-1.5 text-sm text-(--danger) hover:underline disabled:opacity-50"
              >
                <Trash2 size={15} /> Xóa {errorDocuments.length} tài liệu lỗi
              </button>
            ) : null}
          </div>

          {selectedIds.size > 0 ? (
            <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 bg-(--accent-light) px-4 py-2.5 text-sm">
              <strong className="font-semibold">Đã chọn {selectedIds.size} tài liệu</strong>
              <button type="button" onClick={() => setSelectedIds(new Set())} className="text-(--accent) hover:underline">
                Bỏ chọn
              </button>
              {canDeleteSelected ? (
                <button
                  type="button"
                  onClick={onDeleteSelected}
                  disabled={busy}
                  className="ml-auto inline-flex items-center gap-1.5 font-semibold text-(--danger) hover:underline disabled:opacity-50"
                >
                  <Trash2 size={15} /> Xóa đã chọn
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="register">
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      checked={isAllSelected}
                      onChange={() => select(paginatedSources, !isAllSelected)}
                      aria-label={isAllSelected ? "Bỏ chọn trang" : "Chọn trang"}
                      className="block h-4.5 w-4.5 accent-(--accent)"
                    />
                  </th>
                  <th>Văn bản</th>
                  <th>Phòng ban</th>
                  <th>Tình trạng</th>
                  <th>Người tải lên</th>
                  <th className="w-12">
                    <span className="sr-only">Xóa</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {paginatedSources.map((source) => (
                  <tr key={source.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(source.id)}
                        onChange={(event) => select([source], event.target.checked)}
                        aria-label={`Chọn ${source.title}`}
                        className="mt-1 block h-4.5 w-4.5 accent-(--accent)"
                      />
                    </td>
                    <td className="min-w-64">
                      <Link href={`/documents/${source.id}`} className="hover:text-(--accent)">
                        <DocTitle title={source.title} departmentId={source.departmentId} />
                      </Link>
                    </td>
                    <td className="whitespace-nowrap">{source.departmentName ?? "Chưa phân loại"}</td>
                    <td className="min-w-40">
                      <span className="flex items-center gap-2">
                        {statusLabel[source.status] ?? source.status}
                        <StateMark source={source} />
                      </span>
                      {hasGraphProblem(source) ? (
                        <span className="block text-sm text-(--warning)" title={GRAPH_PROBLEM}>
                          {source.graphState === "failed" ? "Đồ thị lỗi" : "Đồ thị thiếu"}
                        </span>
                      ) : null}
                      {source.errorMessage ? (
                        <span className="line-clamp-2 text-sm text-(--danger)" title={source.errorMessage}>
                          {source.errorMessage}
                        </span>
                      ) : null}
                    </td>
                    <td className="whitespace-nowrap">
                      {source.uploaderName ?? "Không rõ"}
                      <time
                        dateTime={source.createdAt}
                        title={new Date(source.createdAt).toLocaleString("vi-VN")}
                        className="block text-sm text-(--text-secondary)"
                      >
                        {formatTimeAgo(source.createdAt)}
                      </time>
                    </td>
                    <td>
                      {mayDelete(source) ? (
                        <button
                          type="button"
                          onClick={() => onDelete(source.id, source.title)}
                          disabled={busy}
                          aria-label={`Xóa ${source.title}`}
                          title="Xóa tài liệu"
                          className="rounded p-1 text-(--text-tertiary) hover:text-(--danger) disabled:opacity-50"
                        >
                          <Trash2 size={17} />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {paginatedSources.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-(--text-secondary)">
                      Không có tài liệu nào ở tình trạng này.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {totalPages > 1 ? (
            <footer className="flex items-center justify-between gap-4 pt-4 text-sm text-(--text-secondary)">
              <p>
                {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filteredSources.length)} trong{" "}
                {filteredSources.length}
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCurrentPage(page - 1)}
                  disabled={page === 1}
                  aria-label="Trang trước"
                  className="btn-ghost px-2.5"
                >
                  <ChevronLeft size={17} />
                </button>
                <span className="tabular-nums">
                  Trang {page}/{totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage(page + 1)}
                  disabled={page === totalPages}
                  aria-label="Trang sau"
                  className="btn-ghost px-2.5"
                >
                  <ChevronRight size={17} />
                </button>
              </div>
            </footer>
          ) : null}
        </div>
      )}
    </div>
  );
}
