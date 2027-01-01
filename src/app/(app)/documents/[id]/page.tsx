"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ReportWarning } from "@/components/report-warning";
import { ChevronDown, ChevronLeft, ChevronUp, LoaderCircle, Pencil, RefreshCw, Search, X } from "lucide-react";
import { useParams } from "next/navigation";
import { DocTitle, FileMark } from "@/components/doc-title";
import { Modal } from "@/components/modal";
import { lineId, Passage, placeId } from "@/components/passage";
import { useLibrary } from "@/components/use-library";
import type { GraphState } from "@/lib/graph/document-state";
import { compareQuestion, groupVersions, splitTitle } from "@/lib/library";
import { blocksOf, markBlocks, searchRanges, type Block, type MarkedBlock } from "@/lib/quotes";
import { chunkBody } from "@/lib/rag/chunk-text";
import DocumentLoading from "./loading";

type Detail = {
  source: {
    title: string;
    departmentId: string | null;
    createdAt: string;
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
  queued: "Chờ xử lý",
  processing: "Đang đọc văn bản",
  vector_ready: "Hỏi đáp được, đang dựng đồ thị",
  graph_ready: "Hỏi đáp được, sắp xong",
  completed: "Dùng được",
  failed: "Lỗi xử lý",
};

type Section = { id: string; title: string; blocks: Block[] };

/** The passages of a document in order, with each chapter and heading once. */
function sectionsOf(chunks: Detail["chunks"], documentTitle?: string): Section[] {
  /** What the text stands under, from the outside in. */
  let chapters: string[] = [];
  let heading = "";
  return chunks.map((chunk) => {
    let depth = 0;
    const blocks = blocksOf(chunk.content, chunk.metadata.heading, documentTitle).filter(({ kind, text }) => {
      if (kind === "text") return true;
      const again = text === (kind === "chapter" ? chapters[depth] : heading);
      if (kind === "heading") {
        heading = text;
        chapters = chapters.slice(0, depth);
        depth = 0;
      } else {
        if (!again) [chapters, heading] = [[...chapters.slice(0, depth), text], ""];
        depth++;
      }
      return !again;
    });
    return { id: chunk.id, title: blocks.find((block) => block.kind === "heading")?.text ?? "", blocks };
  });
}

type Entry = { id: string; chapter: string; title: string; matches: number };

/** The list of contents: every heading, the chapter that begins with it, and how often the search found something there. */
function contentsOf(sections: Array<{ id: string; blocks: MarkedBlock[] }>, documentTitle?: string) {
  const entries: Entry[] = [];
  let chapter = "";
  let matches = 0;
  for (const { id, blocks } of sections) {
    blocks.forEach(({ kind, text, ranges }, i) => {
      matches += ranges.length;
      if (kind === "chapter") {
        chapter = text;
        return;
      }
      if (kind === "heading" || !entries.length) {
        const title = kind === "heading" && text !== documentTitle ? text : "Phần mở đầu";
        entries.push({ id: lineId(id, i), chapter, title, matches: 0 });
        chapter = "";
      }
      entries[entries.length - 1].matches += matches;
      matches = 0;
    });
  }
  return entries;
}

export default function DocumentDetailPage() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [contentSearch, setContentSearch] = useState("");
  const [contentMatchIndex, setContentMatchIndex] = useState(0);
  const contentsRef = useRef<HTMLOListElement>(null);
  const [reading, setReading] = useState<string>();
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
        throw new Error(result.error ?? "Không lưu được nội dung mục này.");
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
            ? "Đã lưu nội dung. Hỏi đáp và tìm kiếm dùng nội dung mới; tệp gốc đã tải lên không đổi."
            : "Đã đổi tên mục.",
      );
      setEditingChunkId(undefined);
      setChunkEditMode(undefined);
    } catch (error) {
      setChunkEditError(
        error instanceof Error ? error.message : "Không lưu được nội dung mục này.",
      );
    } finally {
      setSavingChunkId(undefined);
    }
  };

  const closeEditor = () => {
    setEditingChunkId(undefined);
    setChunkEditMode(undefined);
    setChunkEditError("");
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
        "Xử lý lại văn bản này? Hệ thống sẽ đọc lại tệp gốc từ đầu. Các mục đã sửa tay được giữ nguyên.",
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

  // The other versions of this document, to switch to or compare with.
  const { library, departmentOf } = useLibrary();
  const group = useMemo(
    () => groupVersions(library).find(({ versions }) => versions.some(({ row }) => row.id === params.id)),
    [library, params.id],
  );

  const documentTitle = data?.source?.title;
  const sections = useMemo(() => sectionsOf(data?.chunks ?? [], documentTitle), [data?.chunks, documentTitle]);
  const query = contentSearch.trim();
  const { shown, contents, matchCount } = useMemo(() => {
    let matchCount = 0;
    const shown = sections.map((section) => {
      const blocks = markBlocks(section.blocks, (text) => searchRanges(text, query), matchCount);
      matchCount += blocks.reduce((sum, block) => sum + block.ranges.length, 0);
      return { ...section, blocks };
    });
    return { shown, contents: contentsOf(shown, documentTitle), matchCount };
  }, [sections, query, documentTitle]);
  /** While searching, only the headings under which something was found. */
  const listed = query ? contents.filter((entry) => entry.matches) : contents;

  useEffect(() => {
    if (!matchCount) return;
    document.getElementById(placeId(contentMatchIndex))?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [matchCount, contentMatchIndex, query]);

  // Being read: what stands under the last heading in the upper fifth of the window, or above it.
  useEffect(() => {
    const headings = contents.flatMap(({ id }) => document.getElementById(id) ?? []);
    const observer = new IntersectionObserver(
      () => {
        const line = window.innerHeight / 5;
        setReading((headings.findLast((heading) => heading.getBoundingClientRect().top <= line) ?? headings[0])?.id);
      },
      { rootMargin: "0px 0px -80% 0px" },
    );
    for (const heading of headings) observer.observe(heading);
    return () => observer.disconnect();
  }, [contents]);

  useEffect(() => {
    const list = contentsRef.current;
    const entry = list?.querySelector<HTMLElement>("[aria-current]");
    if (list && entry) list.scrollTo({ top: entry.offsetTop - list.clientHeight / 2 });
  }, [reading]);

  const jumpTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView();
    // The last headings cannot come to the top of the window, where the observer looks.
    setTimeout(() => setReading(id), 100);
  };
  const nextMatch = (step: number) =>
    setContentMatchIndex((current) => (matchCount ? (current + step + matchCount) % matchCount : 0));

  if (loadError) {
    return (
      <div className="page-pad">
        <p role="alert" className="border-2 border-(--danger) bg-(--danger-light) p-4">
          {loadError}
        </p>
        <Link href="/documents" className="btn-ghost mt-4">
          <ChevronLeft size={16} /> Về trang Tài liệu
        </Link>
      </div>
    );
  }

  if (!data?.source) return <DocumentLoading />;

  const { source } = data;
  const { name, unit } = splitTitle(source.title);
  const processing = !["completed", "failed"].includes(source.status);
  const comparison = group ? compareQuestion(group) : "";
  const state = isUpdatingChunkIndex
    ? "Đang cập nhật phần tìm kiếm"
    : hasFailedChunkIndex
      ? "Chưa cập nhật phần tìm kiếm"
      : source.status !== "completed"
        ? (statusLabels[source.status] ?? source.status)
        : "";
  const failedState = !isUpdatingChunkIndex && (hasFailedChunkIndex || source.status === "failed");
  const reprocessButton = (
    <button
      type="button"
      onClick={() => void reprocess()}
      disabled={reprocessing || processing}
      title="Đọc lại toàn bộ văn bản bằng model AI hiện tại. Các mục đã sửa tay được giữ nguyên."
      className="btn-ghost"
    >
      <RefreshCw size={16} aria-hidden="true" className={reprocessing || processing ? "animate-spin" : ""} />
      Xử lý lại
    </button>
  );

  return (
    <div className="page-pad">
      <Link href="/documents" className="inline-flex items-center gap-1 text-sm text-(--accent) hover:underline">
        <ChevronLeft size={16} /> Tài liệu
      </Link>

      <header className="mt-3 flex flex-wrap items-start justify-between gap-x-10 gap-y-5">
        <div className="min-w-0 max-w-3xl">
          <h1 className="display-title flex items-start gap-3 text-[26px] sm:text-[32px]">
            <FileMark departmentId={source.departmentId} className="mt-[0.1em] w-2" />
            <span className="min-w-0 wrap-break-word">
              {name}
              {unit ? <span className="unit-tag ml-3 align-middle tracking-normal">{unit}</span> : null}
            </span>
          </h1>
          <p className="mt-2 text-(--text-secondary)">
            {[
              source.pageCount ? `${source.pageCount} trang` : "",
              `${data.chunks.length} mục`,
              `tải lên ${new Date(source.createdAt).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" })}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p role="status" aria-live="polite" className={failedState ? "text-(--danger)" : "text-(--warning)"}>
            {state ? (
              <span className="mt-1 inline-flex items-center gap-2 font-semibold">
                {failedState ? null : <LoaderCircle aria-hidden="true" className="animate-spin" size={15} />}
                {state}
              </span>
            ) : null}
          </p>
          {group && group.versions.length > 1 ? (
            <p className="mt-3 flex flex-wrap items-center gap-1.5 text-sm">
              <span className="mr-1 text-(--text-secondary)">Bản khác:</span>
              {group.versions
                .filter(({ row }) => row.id !== params.id)
                .map(({ unit: other, row }) => (
                  <Link key={row.id} href={`/documents/${row.id}`} title={row.title} className="unit-tag min-h-8">
                    {other || "Không ghi"}
                  </Link>
                ))}
              {comparison ? (
                <Link href={`/chat?q=${encodeURIComponent(comparison)}`} title={comparison} className="mx-1 text-(--accent) hover:underline">
                  So sánh các bản
                </Link>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {data.canEdit ? reprocessButton : null}
          <Link href={`/chat?source=${params.id}`} className="btn-primary">
            Hỏi về văn bản này
          </Link>
        </div>
      </header>

      {reprocessError || source.errorMessage ? (
        <p role="alert" className="mt-6 border-2 border-(--danger) bg-(--danger-light) px-4 py-3">
          {reprocessError || source.errorMessage}
        </p>
      ) : null}
      {source.status === "completed" && data.graphState ? (
        <div role="status" className="mt-6 border-l-4 border-(--warning) bg-(--warning-light) px-4 py-3">
          <p className="font-semibold">
            {data.graphState === "failed"
              ? "Đồ thị tri thức của tài liệu này chưa được cập nhật."
              : "Một phần tài liệu này chưa vào đồ thị tri thức hoặc chưa được kiểm tra mâu thuẫn."}
          </p>
          <p className="text-sm">
            Vẫn tìm kiếm và hỏi đáp được, nhưng quan hệ và chỗ mâu thuẫn có thể thiếu hoặc đã cũ.{" "}
            {data.canEdit ? "Bấm “Xử lý lại” để làm lại." : "Người tải lên hoặc quản trị viên có thể xử lý lại."}
          </p>
        </div>
      ) : null}

      {data.conflicts?.length ? (
        <details open={data.conflicts.length < 3} className="stamp-note mt-6 px-4 py-3">
          <summary className="font-bold text-(--danger)">
            {data.conflicts.length} chỗ mâu thuẫn
            {data.conflicts.some((c) => c.leftSourceId !== c.rightSourceId) ? " với văn bản khác" : " ngay trong văn bản này"}
          </summary>
          <ul>
            {data.conflicts.map((conflict) => {
              const isLeft = conflict.leftSourceId === params.id;
              const sameDoc = conflict.leftSourceId === conflict.rightSourceId;
              const other = isLeft
                ? { id: conflict.rightSourceId, title: conflict.rightTitle }
                : { id: conflict.leftSourceId, title: conflict.leftTitle };
              return (
                <li key={conflict.id} className="mt-3 border-t border-(--danger)/35 pt-3">
                  {conflict.subject && conflict.attribute ? (
                    <p className="font-semibold">
                      {conflict.subject.charAt(0).toLocaleUpperCase("vi") + conflict.subject.slice(1)}: {conflict.attribute}
                    </p>
                  ) : null}
                  <dl className="mt-1 grid gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                    <dt className="text-(--text-secondary)">{sameDoc ? "Một chỗ ghi" : "Văn bản này ghi"}</dt>
                    <dd>“{isLeft ? conflict.leftText : conflict.rightText}”</dd>
                    <dt>
                      {sameDoc ? (
                        <span className="text-(--text-secondary)">Chỗ khác ghi</span>
                      ) : (
                        <Link href={`/documents/${other.id}`} className="hover:text-(--accent) hover:underline">
                          <DocTitle title={other.title} departmentId={departmentOf(other.id)} />
                        </Link>
                      )}
                    </dt>
                    <dd>“{isLeft ? conflict.rightText : conflict.leftText}”</dd>
                  </dl>
                  {conflict.reason ? <p className="mt-1 text-sm text-(--text-secondary)">{conflict.reason}</p> : null}
                  {conflict.status === "resolved" ? (
                    <p className="mt-1 text-sm font-semibold text-(--success)">
                      Đã được xử lý
                      {conflict.review?.correctSourceId
                        ? `, giá trị đúng: “${conflict.review.correctSourceId === conflict.leftSourceId ? conflict.leftText : conflict.rightText}”`
                        : ""}
                      {conflict.review?.note ? `. ${conflict.review.note}` : ""}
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
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {data.duplicates?.length ? (
        <section aria-label="Văn bản gần trùng" className="mt-4 border-l-4 border-(--warning) bg-(--warning-light) px-4 py-3">
          <h2 className="font-semibold">Nội dung gần trùng với văn bản khác</h2>
          <ul>
            {data.duplicates.map((duplicate) => {
              const isLeft = duplicate.leftSourceId === params.id;
              const other = isLeft
                ? { id: duplicate.rightSourceId, title: duplicate.rightTitle }
                : { id: duplicate.leftSourceId, title: duplicate.leftTitle };
              return (
                <li key={other.id} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link href={`/documents/${other.id}`} className="hover:text-(--accent) hover:underline">
                    <DocTitle title={other.title} departmentId={departmentOf(other.id)} />
                  </Link>
                  <span className="text-sm text-(--text-secondary)">
                    giống {(duplicate.similarity * 100).toFixed(0)}% ở {duplicate.chunkPairs} mục
                  </span>
                  {duplicate.status === "resolved" ? (
                    <span className="text-sm font-semibold text-(--success)">Đã được xử lý</span>
                  ) : (
                    <ReportWarning
                      kind="duplicate"
                      itemKey={duplicate.key}
                      reported={myReports.has(duplicate.key)}
                      canReview={Boolean(data.canReview)}
                      onChange={(on) => toggleReport(duplicate.key, on)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <div className="mt-8 grid gap-x-8 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <nav aria-label="Mục lục" className="hidden lg:block">
          <div className="sticky top-0 flex max-h-dvh flex-col pb-6 pt-3">
            <h2 className="border-b-2 border-(--text) pb-2 font-semibold">Mục lục</h2>
            <ol ref={contentsRef} className="relative min-h-0 overflow-y-auto text-sm">
              {listed.map((entry) => (
                <li key={entry.id}>
                  {entry.chapter ? <p className="pb-1 pt-4 font-semibold">{entry.chapter}</p> : null}
                  <button
                    type="button"
                    onClick={() => jumpTo(entry.id)}
                    aria-current={entry.id === reading ? "true" : undefined}
                    className={`flex w-full gap-2 border-b border-(--border) px-2 py-1.5 text-left hover:bg-(--hover-bg) ${
                      entry.id === reading ? "bg-(--accent-light) font-semibold" : ""
                    }`}
                  >
                    <span className="min-w-0 flex-1">{entry.title}</span>
                    {entry.matches ? <span className="cite self-start">{entry.matches}</span> : null}
                  </button>
                </li>
              ))}
              {query && !listed.length ? <li className="px-2 py-3 text-(--text-secondary)">Không có mục nào khớp.</li> : null}
            </ol>
          </div>
        </nav>

        <section aria-label="Nội dung tài liệu" className="min-w-0">
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 bg-(--bg) py-3">
            <select
              aria-label="Tới mục"
              value={reading ?? ""}
              onChange={(event) => jumpTo(event.target.value)}
              className="field w-full lg:hidden"
            >
              {listed.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title}
                </option>
              ))}
            </select>
            <div className="relative min-w-0 flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
                size={17}
              />
              <input
                type="search"
                aria-label="Tìm trong văn bản này"
                placeholder="Tìm trong văn bản này"
                value={contentSearch}
                onChange={(event) => {
                  setContentSearch(event.target.value);
                  setContentMatchIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  nextMatch(event.shiftKey ? -1 : 1);
                }}
                className="field pl-9.5"
              />
            </div>
            {query ? (
              <div className="flex items-center gap-1.5 text-sm">
                <span aria-live="polite" className="tabular-nums text-(--text-secondary)">
                  {matchCount ? `${contentMatchIndex + 1}/${matchCount} chỗ` : "Không thấy"}
                </span>
                <button type="button" aria-label="Chỗ trước" disabled={!matchCount} onClick={() => nextMatch(-1)} className="btn-ghost px-2.5">
                  <ChevronUp size={17} />
                </button>
                <button type="button" aria-label="Chỗ sau" disabled={!matchCount} onClick={() => nextMatch(1)} className="btn-ghost px-2.5">
                  <ChevronDown size={17} />
                </button>
              </div>
            ) : null}
          </div>

          <div className="bg-(--surface) px-2 py-4 sm:p-8">
            <article className="sheet mx-auto max-w-[50rem] px-5 py-8 text-[17px] leading-[1.65] sm:px-16 sm:py-14">
              {shown.map((section) => (
                <section key={section.id} className="group relative pt-5 first:pt-0">
                  <Passage id={section.id} blocks={section.blocks} current={query ? contentMatchIndex : undefined} />
                  {data.canEdit ? (
                    <div className="reveal absolute right-0 top-3 flex gap-1 rounded-md bg-(--surface-elevated) font-sans text-sm shadow-sm sm:-right-12">
                      <button
                        type="button"
                        onClick={() => startEditingChunk(data.chunks.find(({ id }) => id === section.id)!, "content")}
                        className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 hover:bg-(--hover-bg) hover:text-(--accent)"
                      >
                        <Pencil size={14} /> Sửa
                      </button>
                      {section.title ? (
                        <button
                          type="button"
                          onClick={() => startEditingChunk(data.chunks.find(({ id }) => id === section.id)!, "name")}
                          className="min-h-8 rounded-md px-2 hover:bg-(--hover-bg) hover:text-(--accent)"
                        >
                          Đổi tên mục
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ))}
              {shown.length === 0 ? <p className="py-10 text-center">Văn bản chưa có nội dung đã xử lý.</p> : null}
            </article>
          </div>
        </section>
      </div>

      <details className="mt-10 border-y border-(--border)">
        <summary className="py-3 font-semibold hover:text-(--accent)">Nhật ký xử lý ({data.logs.length} bước)</summary>
        {data.logs.length ? (
          <div className="overflow-x-auto pb-4">
            <table className="register text-sm">
              <thead>
                <tr>
                  <th>Bước</th>
                  <th>Kết quả</th>
                  <th>Lúc</th>
                  <th className="text-right">Thời gian chạy</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map((log) => (
                  <tr key={log.id}>
                    <td>{log.step}</td>
                    <td className={log.ok ? "" : "font-semibold text-(--danger)"}>{log.ok ? "Xong" : "Lỗi"}</td>
                    <td className="whitespace-nowrap">
                      <time dateTime={log.createdAt}>
                        {new Date(log.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
                      </time>
                    </td>
                    <td className="whitespace-nowrap text-right tabular-nums">{log.durationMs.toLocaleString("vi-VN")} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="pb-4 text-sm text-(--text-secondary)">Chưa có bước nào được ghi lại.</p>
        )}
      </details>

      {editingChunkId && chunkEditMode ? (
        <Modal
          title={chunkEditMode === "name" ? "Đổi tên mục" : "Sửa nội dung mục"}
          onClose={closeEditor}
          keep
          wide={chunkEditMode === "content"}
          footer={
            <>
              <button type="button" disabled={Boolean(savingChunkId)} onClick={closeEditor} className="btn-ghost">
                Hủy
              </button>
              <button type="button" disabled={Boolean(savingChunkId)} onClick={() => void saveChunk(editingChunkId)} className="btn-primary">
                {savingChunkId ? "Đang lưu…" : "Lưu"}
              </button>
            </>
          }
        >
          {chunkEditError ? (
            <p role="alert" className="mb-4 border-2 border-(--danger) bg-(--danger-light) px-3 py-2 text-sm">
              {chunkEditError}
            </p>
          ) : null}
          {chunkEditMode === "name" ? (
            <label className="block text-sm font-semibold">
              Tên mục
              <input
                autoFocus
                value={chunkDraftHeading}
                maxLength={200}
                onChange={(event) => setChunkDraftHeading(event.target.value)}
                className="field mt-1.5 font-normal"
              />
            </label>
          ) : (
            <>
              <p className="mb-3">
                Hỏi đáp và tìm kiếm sẽ dùng nội dung bạn lưu ở đây. Tệp gốc không đổi.
              </p>
              <textarea
                aria-label={data.chunks.find(({ id }) => id === editingChunkId)?.metadata.heading || "Nội dung mục"}
                autoFocus
                value={chunkDraftContent}
                maxLength={100_000}
                rows={Math.min(18, Math.max(10, chunkDraftContent.split("\n").length))}
                onChange={(event) => setChunkDraftContent(event.target.value)}
                className="field resize-y leading-7"
              />
              <p className="mt-1 text-right text-xs text-(--text-tertiary)">
                {chunkDraftContent.length.toLocaleString("vi-VN")}/100.000 ký tự
              </p>
            </>
          )}
        </Modal>
      ) : null}
      {chunkEditWarning ? (
        <Modal
          title="Đã lưu nội dung mới"
          onClose={() => setChunkEditWarning("")}
          keep
          footer={
            <button type="button" autoFocus onClick={() => setChunkEditWarning("")} className="btn-primary">
              Tôi đã hiểu
            </button>
          }
        >
          <p>{chunkEditWarning}</p>
        </Modal>
      ) : null}
      {chunkEditSuccess ? (
        <p
          role="status"
          className="fixed inset-x-4 bottom-20 z-30 mx-auto flex max-w-xl items-start gap-3 rounded-lg bg-(--text) px-4 py-3 text-(--bg) shadow-(--shadow-soft) md:bottom-6"
        >
          <span className="flex-1">{chunkEditSuccess}</span>
          <button type="button" aria-label="Đóng" onClick={() => setChunkEditSuccess("")} className="p-0.5">
            <X size={18} />
          </button>
        </p>
      ) : null}
    </div>
  );
}
