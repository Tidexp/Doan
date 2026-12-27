"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ReportWarning } from "@/components/report-warning";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  Copy,
  FileText,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Save,
  Search,
  X,
} from "lucide-react";
import { useParams } from "next/navigation";
import type { GraphState } from "@/lib/graph/document-state";
import { chunkBody } from "@/lib/rag/chunk-text";

type Detail = {
  source: {
    title: string;
    status: string;
    pageCount: number | null;
    chunkCount: number | null;
    errorMessage: string | null;
  };
  graphState: GraphState;
  canEdit: boolean;
  chunks: Array<{
    id: string;
    content: string;
    metadata: {
      heading?: string;
      headingPath?: string[];
      indexingStatus?: "pending" | "failed" | "unavailable";
    };
  }>;
  conflicts?: Array<{
    id: string;
    key: string;
    leftSourceId: string;
    leftTitle: string;
    rightSourceId: string;
    rightTitle: string;
    subject: string | null;
    attribute: string | null;
    leftText: string;
    rightText: string;
    reason: string | null;
    status?: "open" | "resolved" | "dismissed";
    review?: { status: "resolved" | "dismissed"; correctSourceId: string | null; note: string | null } | null;
  }>;
  duplicates?: Array<{
    key: string;
    leftSourceId: string;
    leftTitle: string;
    rightSourceId: string;
    rightTitle: string;
    similarity: number;
    chunkPairs: number;
    status?: "open" | "resolved" | "dismissed";
    review?: { status: "resolved" | "dismissed"; correctSourceId: string | null; note: string | null } | null;
  }>;
  myReports?: string[];
  canReview?: boolean;
  logs: Array<{
    id: string;
    step: string;
    durationMs: number;
    ok: boolean;
    createdAt: string;
  }>;
};

const statusLabels: Record<string, string> = {
  queued: "Trong hàng đợi",
  processing: "Đang xử lý",
  vector_ready: "Đang hoàn tất tìm kiếm",
  graph_ready: "Đang hoàn tất đồ thị",
  completed: "Hoàn tất",
  failed: "Lỗi xử lý",
};

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [contentSearch, setContentSearch] = useState("");
  const [contentMatchIndex, setContentMatchIndex] = useState(0);
  const contentMatchRefs = useRef<HTMLElement[]>([]);
  const contentPanelRef = useRef<HTMLElement>(null);
  const chunkToolbarRef = useRef<HTMLDivElement>(null);
  const chunkRefs = useRef(new Map<string, HTMLElement>());
  const chunkTitleRefs = useRef(new Map<string, HTMLElement>());
  const [activeChunkId, setActiveChunkId] = useState<string>();
  const [editingChunkId, setEditingChunkId] = useState<string>();
  const [chunkEditMode, setChunkEditMode] = useState<"name" | "content">();
  const [chunkDraftHeading, setChunkDraftHeading] = useState("");
  const [chunkDraftContent, setChunkDraftContent] = useState("");
  const [savingChunkId, setSavingChunkId] = useState<string>();
  const [chunkEditError, setChunkEditError] = useState("");
  const [chunkEditWarning, setChunkEditWarning] = useState("");
  const [chunkEditSuccess, setChunkEditSuccess] = useState("");

  const startEditingChunk = (
    chunk: Detail["chunks"][number],
    mode: "name" | "content",
  ) => {
    setEditingChunkId(chunk.id);
    setChunkEditMode(mode);
    setChunkDraftHeading(chunk.metadata?.heading ?? "");
    setChunkDraftContent(chunkBody(chunk.content, chunk.metadata ?? {}));
    setChunkEditError("");
    setChunkEditWarning("");
    setChunkEditSuccess("");
  };

  const saveChunk = async (chunkId: string) => {
    setSavingChunkId(chunkId);
    setChunkEditError("");
    try {
      const response = await fetch(
        `/api/documents/${params.id}/chunks/${chunkId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            heading: chunkDraftHeading,
            content: chunkDraftContent,
          }),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error ?? "Không thể lưu đoạn nội dung.");
      }
      setData((current) =>
        current
          ? {
              ...current,
              chunks: current.chunks.map((chunk) =>
                chunk.id === chunkId ? result.chunk : chunk,
              ),
            }
          : current,
      );
      setChunkEditWarning(result.warning ?? "");
      setChunkEditSuccess(
        result.warning
          ? ""
          : chunkEditMode === "content"
            ? "Nội dung đoạn đã được lưu thành công. Thay đổi này áp dụng cho nội dung đã xử lý và dùng trong chat/tìm kiếm; tệp gốc đã tải lên không bị thay đổi."
            : "Tên đoạn đã được cập nhật thành công.",
      );
      setEditingChunkId(undefined);
      setChunkEditMode(undefined);
    } catch (error) {
      setChunkEditError(
        error instanceof Error ? error.message : "Không thể lưu đoạn nội dung.",
      );
    } finally {
      setSavingChunkId(undefined);
    }
  };

  const [reloadKey, setReloadKey] = useState(0);
  const [reprocessing, setReprocessing] = useState(false);
  const [reprocessError, setReprocessError] = useState("");
  const awaitingReprocess = useRef(false);
  const [myReports, setMyReports] = useState<Set<string>>(new Set());
  const toggleReport = (key: string, on: boolean) =>
    setMyReports((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  /** Status seen by the last poll; a change means the detail is stale. */
  const lastPolledStatus = useRef<string | null>(null);

  const reprocess = async () => {
    if (
      !window.confirm(
        "Xử lý lại toàn bộ tài liệu? Nội dung sẽ được tách đoạn, tạo vector và trích xuất đồ thị lại bằng model AI hiện tại. Các đoạn đã sửa tay được giữ nguyên.",
      )
    ) {
      return;
    }
    setReprocessing(true);
    setReprocessError("");
    try {
      const response = await fetch(`/api/documents/${params.id}/reprocess`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Không thể xử lý lại tài liệu.");
      awaitingReprocess.current = true;
      setData((current) =>
        current ? { ...current, source: { ...current.source, status: "queued", errorMessage: null } } : current,
      );
    } catch (error) {
      setReprocessError(error instanceof Error ? error.message : "Không thể xử lý lại tài liệu.");
    } finally {
      setReprocessing(false);
    }
  };

  useEffect(() => {
    let active = true;
    fetch(`/api/documents/${params.id}`, { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json();
        if (!response.ok) {
          throw new Error(json.error ?? "Không tải được tài liệu.");
        }
        return json as Detail;
      })
      .then((detail) => {
        if (!active) return;
        lastPolledStatus.current = detail.source.status;
        setMyReports(new Set(detail.myReports ?? []));
        setData(detail);
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoadError(
          error instanceof Error ? error.message : "Không tải được tài liệu.",
        );
      });
    return () => {
      active = false;
    };
  }, [params.id, reloadKey]);

  const sourceStatus = data?.source.status;
  const isSavingContent = Boolean(
    savingChunkId && chunkEditMode === "content",
  );
  const hasPendingChunkIndex = Boolean(
    data?.chunks.some((chunk) => chunk.metadata.indexingStatus === "pending"),
  );
  const hasFailedChunkIndex = Boolean(
    data?.chunks.some((chunk) =>
      ["failed", "unavailable"].includes(
        chunk.metadata.indexingStatus ?? "",
      ),
    ),
  );
  const isUpdatingChunkIndex = isSavingContent || hasPendingChunkIndex;

  useEffect(() => {
    if (
      !sourceStatus ||
      (["completed", "failed"].includes(sourceStatus) &&
        !hasPendingChunkIndex)
    ) {
      return;
    }

    let active = true;
    const pollStatus = async () => {
      try {
        const response = await fetch(`/api/documents/${params.id}/status`, {
          cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) {
          throw new Error(result.error ?? "Không thể cập nhật trạng thái.");
        }
        // Chunks, conflicts, duplicates and logs are written as processing moves
        // through its steps (conflicts last): reload the full detail on every status
        // change, not only after a manual reprocess. Otherwise a page opened during
        // processing keeps empty findings until the user refreshes.
        const finished = ["completed", "failed"].includes(result.status);
        const changed = lastPolledStatus.current !== result.status;
        lastPolledStatus.current = result.status;
        if ((awaitingReprocess.current && finished) || changed) {
          if (finished) awaitingReprocess.current = false;
          if (active) setReloadKey((key) => key + 1);
        }
        if (active) {
          setData((current) =>
            current
              ? {
                  ...current,
                  source: {
                    ...current.source,
                    status: result.status,
                    errorMessage: result.errorMessage,
                  },
                  chunks: current.chunks.map((chunk) => {
                    const serverChunk = result.chunks?.find(
                      (entry: {
                        id: string;
                        indexingStatus?: "pending" | "failed" | "unavailable";
                      }) => entry.id === chunk.id,
                    );
                    return serverChunk
                      ? {
                          ...chunk,
                          metadata: {
                            ...chunk.metadata,
                            indexingStatus: serverChunk.indexingStatus,
                          },
                        }
                      : chunk;
                  }),
                }
              : current,
          );
        }
      } catch (error) {
        console.error("Could not refresh document processing status:", error);
      }
    };

    void pollStatus();
    const timer = setInterval(() => void pollStatus(), 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [sourceStatus, hasPendingChunkIndex, params.id]);

  const filteredChunks = useMemo(() => {
    if (!data) return [];
    const query = contentSearch.trim().toLocaleLowerCase();
    if (!query) return data.chunks;
    return data.chunks.filter((chunk) =>
      chunk.content.toLocaleLowerCase().includes(query),
    );
  }, [data, contentSearch]);

  const contentMatchCount = useMemo(() => {
    const query = contentSearch.trim();
    if (!query) return 0;
    const matcher = new RegExp(
      query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      "gi",
    );
    return filteredChunks.reduce(
      (count, chunk) => count + (chunk.content.match(matcher)?.length ?? 0),
      0,
    );
  }, [filteredChunks, contentSearch]);

  const contentMatchPosition = useMemo(
    () => ({ index: contentMatchIndex, query: contentSearch }),
    [contentMatchIndex, contentSearch],
  );

  useEffect(() => {
    if (contentMatchCount > 0) {
      contentMatchRefs.current[contentMatchPosition.index]?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }
  }, [contentMatchCount, contentMatchPosition]);

  const updateActiveChunk = useCallback(() => {
    const panel = contentPanelRef.current;
    if (!panel) return;
    const toolbarBottom =
      chunkToolbarRef.current?.getBoundingClientRect().bottom ??
      panel.getBoundingClientRect().top;
    let activeId: string | undefined;
    let closestTop = Number.NEGATIVE_INFINITY;
    for (const chunk of filteredChunks) {
      const element = chunkRefs.current.get(chunk.id);
      if (!element) continue;
      const top = element.getBoundingClientRect().top;
      if (
        top <= toolbarBottom + 16 &&
        element.getBoundingClientRect().bottom > toolbarBottom &&
        top > closestTop
      ) {
        activeId = chunk.id;
        closestTop = top;
      }
    }
    setActiveChunkId(activeId ?? filteredChunks[0]?.id);
  }, [filteredChunks]);

  useEffect(() => {
    updateActiveChunk();
  }, [updateActiveChunk]);

  function jumpToChunk(chunkId: string) {
    const panel = contentPanelRef.current;
    const chunkTitle = chunkTitleRefs.current.get(chunkId);
    if (!panel || !chunkTitle) return;
    const toolbarBottom =
      chunkToolbarRef.current?.getBoundingClientRect().bottom ??
      panel.getBoundingClientRect().top;
    const chunkTop = chunkTitle.getBoundingClientRect().top;
    panel.scrollTo({
      top: panel.scrollTop + chunkTop - toolbarBottom - 12,
      behavior: "smooth",
    });
    setActiveChunkId(chunkId);
  }

  if (loadError) {
    return (
      <div className="w-full px-4 py-10 sm:px-6 lg:px-8">
        <p role="alert" className="rounded-xl border border-(--danger)/40 bg-(--danger-light) p-4 text-sm text-(--danger)">
          {loadError}
        </p>
      </div>
    );
  }

  if (!data?.source) {
    return (
      <div
        aria-busy="true"
        aria-label="Đang tải chi tiết tài liệu"
        className="w-full space-y-8 px-4 py-7 sm:px-6 lg:px-8 lg:py-10"
      >
        <div className="space-y-3">
          <div className="h-9 w-2/3 skeleton rounded" />
          <div className="h-4 w-56 skeleton rounded" />
        </div>
        <section>
          <div className="mb-3 h-5 w-40 skeleton rounded" />
          <div className="overflow-hidden rounded-xl border border-(--line) bg-(--bg-elev)">
            {Array.from({ length: 4 }, (_, index) => (
              <div
                key={index}
                className="flex justify-between border-b border-(--line) px-4 py-3 last:border-0"
              >
                <div className="h-4 w-44 skeleton rounded" />
                <div className="h-4 w-14 skeleton rounded" />
              </div>
            ))}
          </div>
        </section>
        <section className="space-y-3">
          <div className="h-5 w-24 skeleton rounded" />
          {Array.from({ length: 4 }, (_, index) => (
            <div
              key={index}
              className="h-28 skeleton rounded-xl border border-(--line) bg-(--bg-elev)"
            />
          ))}
        </section>
      </div>
    );
  }

  return (
    <div className="w-full px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
      <header className="mb-7 overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev) shadow-sm">
        <div className="flex items-start gap-4 bg-linear-to-br from-(--accent-light) via-(--bg-elev) to-(--surface) p-5 sm:p-7">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-(--accent) text-(--accent-fg) shadow-sm">
            <FileText size={22} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-(--surface-elevated) px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-(--muted) ring-1 ring-(--line)">
                Tài liệu
              </span>
              <span
                className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                  hasFailedChunkIndex || data.source.status === "failed"
                    ? "bg-(--danger-light) text-(--danger)"
                    : isUpdatingChunkIndex || data.source.status !== "completed"
                      ? "bg-(--warning-light) text-(--warning)"
                      : "bg-(--success-light) text-(--success)"
                }`}
                role="status"
                aria-live="polite"
              >
                {isUpdatingChunkIndex ||
                !["completed", "failed"].includes(data.source.status) ? (
                  <LoaderCircle
                    aria-hidden="true"
                    className="mr-1 inline animate-spin"
                    size={12}
                  />
                ) : null}
                {isUpdatingChunkIndex
                  ? "Đang cập nhật chỉ mục"
                  : hasFailedChunkIndex
                    ? "Chỉ mục chưa cập nhật"
                    : statusLabels[data.source.status] ?? data.source.status}
              </span>
            </div>
            <h2 className="wrap-break-word text-2xl font-semibold tracking-tight text-(--ink) sm:text-3xl">
              {data.source.title}
            </h2>
            {reprocessError ? (
              <p role="alert" className="mt-2 text-sm text-(--danger)">
                {reprocessError}
              </p>
            ) : null}
          </div>
          {data.canEdit ? (
            <button
              type="button"
              onClick={() => void reprocess()}
              disabled={reprocessing || !["completed", "failed"].includes(data.source.status)}
              title="Tách đoạn, tạo vector và trích xuất đồ thị lại bằng model AI hiện tại"
              className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-(--line) bg-(--surface-elevated) px-3 py-2 text-sm font-medium text-(--ink) shadow-sm transition hover:border-(--accent) hover:text-(--accent) disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                size={15}
                aria-hidden="true"
                className={reprocessing || !["completed", "failed"].includes(data.source.status) ? "animate-spin" : ""}
              />
              <span className="hidden sm:inline">Xử lý lại</span>
            </button>
          ) : null}
        </div>
        <div className="grid grid-cols-2 divide-x divide-(--line) border-t border-(--line) bg-(--surface) sm:grid-cols-3">
          <div className="px-5 py-3.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-(--muted)">
              Trang
            </p>
            <p className="mt-1 text-lg font-semibold">
              {data.source.pageCount ?? "—"}
            </p>
          </div>
          <div className="px-5 py-3.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-(--muted)">
              Đoạn nội dung
            </p>
            <p className="mt-1 text-lg font-semibold">
              {data.source.chunkCount ?? data.chunks.length}
            </p>
          </div>
          <div className="col-span-2 border-t border-(--line) px-5 py-3.5 sm:col-span-1 sm:border-l sm:border-t-0">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-(--muted)">
              Thời gian xử lý
            </p>
            <p className="mt-1 text-sm font-medium">
              {data.logs[0]
                ? new Date(data.logs[0].createdAt).toLocaleString("vi-VN", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : "Chưa có"}
            </p>
          </div>
        </div>
      </header>
      {data.source.errorMessage ? (
        <p
          role="alert"
          className="mb-6 flex items-start gap-2 rounded-xl border border-(--danger)/40 bg-(--danger-light) p-4 text-sm text-(--danger)"
        >
          <AlertCircle className="mt-0.5 shrink-0" size={17} />
          {data.source.errorMessage}
        </p>
      ) : null}
      {data.source.status === "completed" && data.graphState ? (
        <div
          role="status"
          className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-(--warning)/40 bg-(--warning-light) p-4 text-sm"
        >
          <AlertTriangle className="shrink-0 text-(--warning)" size={17} />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-(--text)">
              {data.graphState === "failed"
                ? "Đồ thị tri thức của tài liệu này chưa được cập nhật."
                : "Một phần tài liệu này chưa vào đồ thị tri thức hoặc chưa được kiểm tra mâu thuẫn."}
            </p>
            <p className="mt-0.5 text-xs text-(--muted)">
              Tìm kiếm và hỏi đáp vẫn dùng được, nhưng quan hệ, mâu thuẫn và cộng đồng liên quan có thể thiếu hoặc đã cũ.
              {data.canEdit ? "" : " Người tải lên hoặc quản trị viên có thể xử lý lại."}
            </p>
          </div>
          {data.canEdit ? (
            <button
              type="button"
              onClick={() => void reprocess()}
              disabled={reprocessing}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-(--line) bg-(--surface-elevated) px-3 py-2 text-xs font-medium text-(--ink) transition hover:border-(--accent) hover:text-(--accent) disabled:opacity-50"
            >
              <RefreshCw size={14} aria-hidden="true" className={reprocessing ? "animate-spin" : ""} />
              Xử lý lại
            </button>
          ) : null}
        </div>
      ) : null}
      {data.conflicts?.length || data.duplicates?.length ? (
        <section
          aria-label="Chất lượng dữ liệu"
          className="mb-6 space-y-3 rounded-xl border border-(--warning)/40 bg-(--warning-light) p-4 text-sm"
        >
          {data.conflicts?.map((conflict) => {
            const otherIsRight = conflict.leftSourceId === params.id;
            const here = otherIsRight ? conflict.leftText : conflict.rightText;
            const there = otherIsRight ? conflict.rightText : conflict.leftText;
            const otherId = otherIsRight ? conflict.rightSourceId : conflict.leftSourceId;
            const otherTitle = otherIsRight ? conflict.rightTitle : conflict.leftTitle;
            const sameDoc = conflict.leftSourceId === conflict.rightSourceId;
            return (
              <div key={conflict.id} className="flex items-start gap-2">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-(--danger)" />
                <div className="min-w-0">
                  <p className="font-medium text-(--text)">
                    Mâu thuẫn
                    {conflict.subject && conflict.attribute
                      ? ` về ${conflict.subject} · ${conflict.attribute}`
                      : ""}
                    : “{here}” ⟷ “{there}”
                    {sameDoc ? " (trong cùng tài liệu)" : ""}
                  </p>
                  {!sameDoc && (
                    <Link href={`/documents/${otherId}`} className="text-xs text-(--muted) hover:text-(--accent)">
                      so với: {otherTitle}
                    </Link>
                  )}
                  {conflict.reason && <p className="text-xs text-(--muted)">{conflict.reason}</p>}
                  {conflict.status === "resolved" ? (
                    <p className="text-xs font-medium text-(--success)">
                      Đã được xử lý
                      {conflict.review?.correctSourceId
                        ? ` · giá trị đúng: “${conflict.review.correctSourceId === conflict.leftSourceId ? conflict.leftText : conflict.rightText}”`
                        : ""}
                      {conflict.review?.note ? ` · ${conflict.review.note}` : ""}
                    </p>
                  ) : (
                    <ReportWarning
                      kind="conflict"
                      itemKey={conflict.key}
                      reported={myReports.has(conflict.key)}
                      canReview={Boolean(data.canReview)}
                      onChange={(on) => toggleReport(conflict.key, on)}
                    />
                  )}
                </div>
              </div>
            );
          })}
          {data.duplicates?.map((duplicate) => {
            const otherId =
              duplicate.leftSourceId === params.id ? duplicate.rightSourceId : duplicate.leftSourceId;
            const otherTitle =
              duplicate.leftSourceId === params.id ? duplicate.rightTitle : duplicate.leftTitle;
            return (
              <div key={otherId} className="flex flex-wrap items-start gap-2">
                <Copy size={16} className="mt-0.5 shrink-0 text-(--warning)" />
                <p className="text-(--text)">
                  Gần trùng lặp với{" "}
                  <Link href={`/documents/${otherId}`} className="font-medium hover:text-(--accent)">
                    {otherTitle}
                  </Link>{" "}
                  <span className="text-(--muted)">
                    ({(duplicate.similarity * 100).toFixed(0)}% · {duplicate.chunkPairs} cặp đoạn)
                  </span>
                </p>
                <div className="basis-full pl-6">
                  {duplicate.status === "resolved" ? (
                    <p className="text-xs font-medium text-(--success)">Đã được xử lý</p>
                  ) : (
                    <ReportWarning
                      kind="duplicate"
                      itemKey={duplicate.key}
                      reported={myReports.has(duplicate.key)}
                      canReview={Boolean(data.canReview)}
                      onChange={(on) => toggleReport(duplicate.key, on)}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </section>
      ) : null}
      {chunkEditError ? (
        <p
          role="alert"
          className="mb-4 rounded-xl border border-(--danger)/40 bg-(--danger-light) px-4 py-3 text-sm text-(--danger)"
        >
          {chunkEditError}
        </p>
      ) : null}
      <section
        ref={contentPanelRef}
        aria-label="Nội dung tài liệu"
        onScroll={updateActiveChunk}
        className="mb-8 max-h-[min(72dvh,56rem)] overscroll-contain overflow-y-auto rounded-2xl border border-(--line) bg-(--surface) shadow-sm"
      >
      <div
        ref={chunkToolbarRef}
        className="sticky top-0 z-10 border-b border-(--line) bg-(--bg-elev)/95 px-4 py-3 backdrop-blur sm:px-5"
      >
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <h3 className="font-semibold">Nội dung tài liệu</h3>
            <p className="mt-1 text-xs text-(--muted)" aria-live="polite">
              {contentSearch.trim()
                ? `${contentMatchCount} kết quả · ${filteredChunks.length} / ${data.chunks.length} đoạn`
                : `${data.chunks.length} đoạn nội dung`}
            </p>
          </div>
          <div className="flex w-full min-w-0 flex-col gap-2 sm:flex-row xl:w-auto xl:flex-1">
            <label className="sr-only" htmlFor="chunk-jump">
              Chọn đoạn nội dung
            </label>
            <select
              id="chunk-jump"
              value={activeChunkId ?? ""}
              onChange={(event) => jumpToChunk(event.target.value)}
              className="min-h-10 min-w-0 flex-1 rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm text-foreground outline-none focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
            >
              {filteredChunks.map((chunk, index) => {
                const originalIndex =
                  data.chunks.findIndex((entry) => entry.id === chunk.id) + 1;
                return (
                  <option key={chunk.id} value={chunk.id}>
                    {`Đoạn ${originalIndex}: ${chunk.metadata?.heading || "Nội dung"}`}
                    {index === 0 && contentSearch.trim()
                      ? " · khớp tìm kiếm"
                      : ""}
                  </option>
                );
              })}
            </select>
            <span className="flex min-h-10 items-center justify-center rounded-lg bg-(--accent-light) px-3 text-xs font-semibold text-(--accent)">
              {activeChunkId
                ? `Đang xem đoạn ${
                    data.chunks.findIndex(
                      (chunk) => chunk.id === activeChunkId,
                    ) + 1
                  } / ${data.chunks.length}`
                : "Không có đoạn"}
            </span>
          </div>
          <div className="w-full min-w-0 xl:max-w-sm xl:flex-1">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--muted)"
                size={17}
              />
              <input
                type="search"
                aria-label="Tìm trong nội dung tài liệu"
                placeholder="Tìm trong nội dung..."
                value={contentSearch}
                onChange={(event) => {
                  setContentSearch(event.target.value);
                  setContentMatchIndex(0);
                  contentMatchRefs.current = [];
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  if (!contentMatchCount) return;
                  setContentMatchIndex((current) =>
                    event.shiftKey
                      ? (current - 1 + contentMatchCount) % contentMatchCount
                      : (current + 1) % contentMatchCount,
                  );
                }}
                className="min-h-10 w-full rounded-lg border border-(--line) bg-(--surface-elevated) pl-10 pr-3 text-sm outline-none transition placeholder:text-(--text-tertiary) focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
              />
            </div>
            {contentSearch.trim() ? (
              <div className="mt-1 flex items-center justify-between text-xs text-(--muted)">
                <span aria-live="polite">
                  {contentMatchCount
                    ? `${contentMatchIndex + 1} / ${contentMatchCount}`
                    : "Không tìm thấy kết quả"}
                </span>
                <span className="flex gap-1">
                  <button
                    type="button"
                    aria-label="Kết quả trước"
                    disabled={!contentMatchCount}
                    onClick={() =>
                      setContentMatchIndex((current) =>
                        (current - 1 + contentMatchCount) % contentMatchCount,
                      )
                    }
                    className="rounded px-2 py-1 hover:bg-(--surface) disabled:opacity-40"
                  >
                    <ChevronUp size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label="Kết quả tiếp theo"
                    disabled={!contentMatchCount}
                    onClick={() =>
                      setContentMatchIndex(
                        (current) => (current + 1) % contentMatchCount,
                      )
                    }
                    className="rounded px-2 py-1 hover:bg-(--surface) disabled:opacity-40"
                  >
                    <ChevronDown size={15} />
                  </button>
                </span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <div className="space-y-4 p-3 sm:p-4">
        {(() => {
          let matchIndex = 0;
          return filteredChunks.map((chunk) => {
            const chunkIndex = data.chunks.findIndex(
              (entry) => entry.id === chunk.id,
            );
            return (
            <article
              key={chunk.id}
              ref={(element) => {
                if (element) chunkRefs.current.set(chunk.id, element);
                else chunkRefs.current.delete(chunk.id);
              }}
              aria-current={activeChunkId === chunk.id ? "true" : undefined}
              className={`overflow-hidden rounded-2xl border bg-(--bg-elev) shadow-sm transition ${
                activeChunkId === chunk.id
                  ? "border-(--accent) ring-2 ring-(--accent)/20"
                  : "border-(--line) hover:border-(--text-tertiary) hover:shadow-md"
              }`}
            >
              <div
                ref={(element) => {
                  if (element) chunkTitleRefs.current.set(chunk.id, element);
                  else chunkTitleRefs.current.delete(chunk.id);
                }}
                className="flex items-center gap-3 border-b border-(--line) bg-(--hover-bg) px-4 py-3"
              >
                <span className="flex h-7 min-w-7 items-center justify-center rounded-lg bg-(--accent-light) px-2 text-xs font-semibold text-(--accent)">
                  {String(chunkIndex + 1).padStart(2, "0")}
                </span>
                <h4 className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-widest text-(--muted)">
                  {chunk.metadata?.heading || "Đoạn nội dung"}
                </h4>
                {data.canEdit ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEditingChunk(chunk, "name")}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-(--line) bg-(--surface-elevated) px-2.5 text-xs font-medium text-(--muted) hover:text-(--accent)"
                    >
                      <Pencil size={14} />
                      Đổi tên
                    </button>
                    <button
                      type="button"
                      onClick={() => startEditingChunk(chunk, "content")}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-(--line) bg-(--surface-elevated) px-2.5 text-xs font-medium text-(--muted) hover:text-(--accent)"
                    >
                      <Pencil size={14} />
                      Sửa nội dung
                    </button>
                  </div>
                ) : null}
                <span className="font-mono text-[10px] text-(--text-tertiary)">
                  {chunk.id.slice(0, 8)}
                </span>
              </div>
              <div className="px-4 py-5 sm:px-6 sm:py-6">
                <p className="whitespace-pre-wrap text-sm leading-7 text-(--text)">
                  {contentSearch.trim()
                      ? chunkBody(chunk.content, chunk.metadata ?? {})
                          .split(
                          new RegExp(
                            `(${contentSearch.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
                            "gi",
                          ),
                        )
                        .map((part, index) => {
                          if (
                            part.toLocaleLowerCase() !==
                            contentSearch.trim().toLocaleLowerCase()
                          ) {
                            return part;
                          }
                          const currentMatchIndex = matchIndex++;
                          return (
                            <mark
                              key={`match-${index}`}
                              ref={(element) => {
                                if (element) {
                                  contentMatchRefs.current[currentMatchIndex] =
                                    element;
                                }
                              }}
                              className={
                                currentMatchIndex === contentMatchIndex
                                  ? "rounded bg-(--warning)/35 px-0.5 text-(--ink) ring-2 ring-(--warning)/30"
                                  : "rounded bg-(--warning-light) px-0.5 text-(--ink)"
                              }
                            >
                              {part}
                            </mark>
                          );
                        })
                      : chunkBody(chunk.content, chunk.metadata ?? {})}
                </p>
              </div>
            </article>
            );
          });
        })()}
        {filteredChunks.length === 0 ? (
          <p className="rounded-xl border border-dashed border-(--line) bg-(--bg-elev) px-4 py-8 text-center text-sm text-(--muted)">
            {contentSearch.trim()
              ? "Không tìm thấy nội dung phù hợp."
              : "Tài liệu chưa có nội dung đã xử lý."}
          </p>
        ) : null}
      </div>
      </section>

      <details className="mt-10 overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-4 transition hover:bg-(--hover-bg) sm:px-5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-(--surface) text-(--muted)">
            <Clock3 size={17} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Nhật ký xử lý</span>
            <span className="mt-0.5 block text-xs text-(--muted)">
              {data.logs.length} bước xử lý · chi tiết kỹ thuật
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="text-(--muted)"
            size={18}
          />
        </summary>
        <div className="border-t border-(--line)">
          {data.logs.length ? (
            <div className="divide-y divide-(--line)">
              {data.logs.map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm sm:px-5"
                >
                  {log.ok ? (
                    <CheckCircle2
                      aria-label="Thành công"
                      className="shrink-0 text-(--success)"
                      size={16}
                    />
                  ) : (
                    <AlertCircle
                      aria-label="Thất bại"
                      className="shrink-0 text-(--danger)"
                      size={16}
                    />
                  )}
                  <span className="min-w-0 flex-1 font-medium">{log.step}</span>
                  <time
                    className="text-xs text-(--muted)"
                    dateTime={log.createdAt}
                  >
                    {new Date(log.createdAt).toLocaleString("vi-VN", {
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </time>
                  <span className="w-16 text-right font-mono text-xs text-(--muted)">
                    {log.durationMs} ms
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="px-5 py-4 text-sm text-(--muted)">
              Chưa có nhật ký xử lý.
            </p>
          )}
        </div>
      </details>
      {editingChunkId && chunkEditMode ? (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-4"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget &&
              savingChunkId !== editingChunkId
            ) {
              setEditingChunkId(undefined);
              setChunkEditMode(undefined);
              setChunkEditError("");
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="chunk-edit-dialog-title"
            className="flex max-h-[min(90vh,52rem)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev) shadow-2xl"
          >
            <header className="flex items-start gap-3 border-b border-(--line) px-5 py-4">
              <div className="min-w-0 flex-1">
                <h2 id="chunk-edit-dialog-title" className="font-semibold">
                  {chunkEditMode === "name"
                    ? "Đổi tên đoạn"
                    : "Sửa nội dung đoạn"}
                </h2>
                <p className="mt-1 truncate text-xs text-(--muted)">
                  {data.chunks.find((chunk) => chunk.id === editingChunkId)
                    ?.metadata?.heading || "Đoạn nội dung"}
                </p>
              </div>
              <button
                type="button"
                disabled={savingChunkId === editingChunkId}
                aria-label="Đóng cửa sổ chỉnh sửa"
                onClick={() => {
                  setEditingChunkId(undefined);
                  setChunkEditMode(undefined);
                  setChunkEditError("");
                }}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-(--line) text-(--muted) hover:bg-(--surface) disabled:opacity-40"
              >
                <X size={17} />
              </button>
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
              {chunkEditError ? (
                <p
                  role="alert"
                  className="rounded-lg border border-(--danger)/40 bg-(--danger-light) px-3 py-2 text-sm text-(--danger)"
                >
                  {chunkEditError}
                </p>
              ) : null}
              {chunkEditMode === "name" ? (
                <div className="space-y-2">
                  <label
                    htmlFor="chunk-edit-heading"
                    className="block text-sm font-medium"
                  >
                    Tên đoạn
                  </label>
                  <input
                    id="chunk-edit-heading"
                    autoFocus
                    value={chunkDraftHeading}
                    maxLength={200}
                    placeholder="Tên đoạn nội dung"
                    onChange={(event) => setChunkDraftHeading(event.target.value)}
                    className="min-h-11 w-full rounded-lg border border-(--line) bg-(--surface-elevated) px-3 text-sm outline-none focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="rounded-lg border border-(--warning)/40 bg-(--warning-light) px-3 py-2 text-sm leading-5 text-(--warning)">
                    Thay đổi nội dung ảnh hưởng đến kết quả tìm kiếm và câu trả
                    lời trong chat. Chỉ mục sẽ được cập nhật sau khi lưu.
                  </p>
                  <div className="space-y-2">
                    <label
                      htmlFor="chunk-edit-content"
                      className="block text-sm font-medium"
                    >
                      Nội dung đoạn
                    </label>
                    <textarea
                      id="chunk-edit-content"
                      autoFocus
                      value={chunkDraftContent}
                      maxLength={100_000}
                      rows={Math.min(
                        20,
                        Math.max(10, chunkDraftContent.split("\n").length),
                      )}
                      onChange={(event) => setChunkDraftContent(event.target.value)}
                      className="min-h-64 w-full resize-y rounded-xl border border-(--line) bg-(--surface-elevated) p-4 text-sm leading-7 text-foreground outline-none focus:border-(--accent) focus:ring-2 focus:ring-(--accent-light)"
                    />
                    <p className="text-right text-xs text-(--muted)">
                      {chunkDraftContent.length.toLocaleString()} / 100,000
                    </p>
                  </div>
                </div>
              )}
            </div>
            <footer className="flex justify-end gap-2 border-t border-(--line) bg-(--hover-bg) px-5 py-3">
              <button
                type="button"
                disabled={savingChunkId === editingChunkId}
                onClick={() => {
                  setEditingChunkId(undefined);
                  setChunkEditMode(undefined);
                  setChunkEditError("");
                }}
                className="min-h-10 rounded-lg border border-(--line) bg-(--surface-elevated) px-4 text-sm font-medium hover:bg-(--surface) disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={savingChunkId === editingChunkId}
                onClick={() => void saveChunk(editingChunkId)}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-(--accent) px-4 text-sm font-semibold text-(--accent-fg) hover:opacity-90 disabled:opacity-50"
              >
                <Save size={15} />
                {savingChunkId === editingChunkId ? "Đang lưu..." : "Lưu"}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {chunkEditWarning ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="chunk-index-warning-title"
            aria-describedby="chunk-index-warning-description"
            className="w-full max-w-lg overflow-hidden rounded-2xl border-2 border-(--danger) bg-(--surface-elevated) shadow-2xl"
          >
            <header className="flex items-center gap-3 bg-(--danger) px-5 py-4 text-(--accent-fg)">
              <AlertCircle aria-hidden="true" size={25} className="shrink-0" />
              <div>
                <p className="text-xs font-bold uppercase tracking-[0.12em] text-(--accent-fg)/80">
                  Cảnh báo quan trọng
                </p>
                <h2
                  id="chunk-index-warning-title"
                  className="mt-1 text-lg font-bold"
                >
                  Nội dung đã lưu nhưng chỉ mục chưa sẵn sàng
                </h2>
              </div>
            </header>
            <div className="space-y-3 px-5 py-5 text-sm leading-6 text-(--text)">
              <p id="chunk-index-warning-description">{chunkEditWarning}</p>
              <p className="rounded-lg border border-(--danger)/40 bg-(--danger-light) px-3 py-2 font-medium text-(--danger)">
                Không dựa vào câu trả lời hoặc kết quả tìm kiếm liên quan đến
                đoạn này cho đến khi chỉ mục được cập nhật.
              </p>
            </div>
            <footer className="flex justify-end border-t border-(--line) bg-(--hover-bg) px-5 py-3">
              <button
                type="button"
                autoFocus
                onClick={() => setChunkEditWarning("")}
                className="rounded-lg bg-(--danger) px-4 py-2.5 text-sm font-semibold text-(--accent-fg) hover:bg-(--danger) focus:outline-none focus:ring-2 focus:ring-(--danger) focus:ring-offset-2 focus:ring-offset-(--surface)"
              >
                Tôi đã hiểu
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {chunkEditSuccess ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="chunk-edit-success-title"
            className="w-full max-w-md overflow-hidden rounded-2xl border border-(--success)/40 bg-(--surface-elevated) shadow-2xl"
          >
            <header className="flex items-center gap-3 bg-(--success) px-5 py-4 text-(--accent-fg)">
              <CheckCircle2 aria-hidden="true" size={24} className="shrink-0" />
              <h2 id="chunk-edit-success-title" className="text-lg font-bold">
                Cập nhật thành công
              </h2>
            </header>
            <div className="px-5 py-5 text-sm leading-6 text-(--text)">
              {chunkEditSuccess}
            </div>
            <footer className="flex justify-end border-t border-(--line) bg-(--hover-bg) px-5 py-3">
              <button
                type="button"
                autoFocus
                onClick={() => setChunkEditSuccess("")}
                className="rounded-lg bg-(--success) px-4 py-2.5 text-sm font-semibold text-(--accent-fg) hover:bg-(--success-hover) focus:outline-none focus:ring-2 focus:ring-(--success) focus:ring-offset-2 focus:ring-offset-(--surface)"
              >
                Đóng
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  );
}
