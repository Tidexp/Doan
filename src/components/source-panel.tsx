"use client";

import {
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FileText,
  LoaderCircle,
  Search,
  X,
} from "lucide-react";

export function pageLabel(citation: { pageStart?: number; pageEnd?: number }) {
  if (!citation.pageStart) return "";
  return citation.pageEnd && citation.pageEnd !== citation.pageStart
    ? `tr. ${citation.pageStart}–${citation.pageEnd}`
    : `tr. ${citation.pageStart}`;
}


export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}


/* ------------------------------------------------------------------ */
/* Resizable sidebars                                                  */
/* ------------------------------------------------------------------ */

export function useResizableWidth(
  storageKey: string,
  defaultWidth: number,
  min: number,
  max: number,
  edge: "left" | "right",
) {
  const [width, setWidth] = useState(defaultWidth);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (saved >= min && saved <= max) setWidth(saved);
    } catch {
      // storage unavailable — keep default
    }
  }, [storageKey, min, max]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = width;
      let latest = startWidth;
      setDragging(true);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (moveEvent: PointerEvent) => {
        const delta = moveEvent.clientX - startX;
        const next = edge === "right" ? startWidth + delta : startWidth - delta;
        latest = Math.min(max, Math.max(min, next));
        setWidth(latest);
      };
      const onUp = () => {
        setDragging(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        try {
          localStorage.setItem(storageKey, String(latest));
        } catch {
          // ignore
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [width, edge, min, max, storageKey],
  );

  const reset = useCallback(() => {
    setWidth(defaultWidth);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
  }, [defaultWidth, storageKey]);

  return { width, dragging, onPointerDown, reset };
}

export function ResizeHandle({
  side,
  dragging,
  onPointerDown,
  onDoubleClick,
}: {
  side: "left" | "right";
  dragging: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      title="Kéo để đổi kích thước · nhấp đúp để đặt lại"
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      className={`group absolute inset-y-0 z-20 hidden w-2 cursor-col-resize lg:block ${
        side === "right" ? "-right-1" : "-left-1"
      }`}
    >
      <div
        className={`mx-auto h-full w-0.5 transition-colors ${
          dragging ? "bg-(--accent)" : "bg-transparent group-hover:bg-(--accent)/60"
        }`}
      />
    </div>
  );
}


export function ChunkPicker({
  outline,
  currentIndex,
  citedIndexes,
  loading,
  onSelect,
  markedFilterLabel = "Chỉ trích dẫn",
}: {
  outline: ChunkOutline[];
  currentIndex?: number;
  citedIndexes: Map<number, string[]>;
  loading: boolean;
  onSelect: (chunkIndex: number) => void;
  markedFilterLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [onlyCited, setOnlyCited] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() =>
      activeRef.current?.scrollIntoView({ block: "center" }),
    );
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = outline.find((chunk) => chunk.chunkIndex === currentIndex);
  const position = current ? outline.indexOf(current) : -1;
  const query = filter.trim().toLowerCase();
  const visible = outline.filter((chunk) => {
    if (onlyCited && !citedIndexes.has(chunk.chunkIndex)) return false;
    if (!query) return true;
    return (
      String(chunk.chunkIndex + 1) === query ||
      (chunk.heading ?? "").toLowerCase().includes(query) ||
      chunk.preview.toLowerCase().includes(query)
    );
  });

  const go = (offset: number) => {
    const target = outline[position + offset];
    if (target) onSelect(target.chunkIndex);
  };

  return (
    <div ref={rootRef} className="relative flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => go(-1)}
        disabled={position <= 0 || loading}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-(--border) text-(--text-secondary) transition hover:bg-(--hover-bg) disabled:opacity-40"
        title="Đoạn trước"
      >
        <ChevronLeft size={16} />
      </button>

      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="listbox"
        className={`flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-(--surface-elevated) px-3 text-left text-sm transition ${
          open ? "border-(--accent)" : "border-(--border) hover:border-(--text-tertiary)"
        }`}
      >
        <span className="shrink-0 font-mono text-xs text-(--text-tertiary)">
          {current ? `${position + 1}/${outline.length}` : `–/${outline.length}`}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">
          {current
            ? current.heading || current.preview || `Đoạn ${current.chunkIndex + 1}`
            : "Chọn đoạn"}
        </span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-(--text-tertiary) transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      <button
        type="button"
        onClick={() => go(1)}
        disabled={position < 0 || position >= outline.length - 1 || loading}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-(--border) text-(--text-secondary) transition hover:bg-(--hover-bg) disabled:opacity-40"
        title="Đoạn sau"
      >
        <ChevronRight size={16} />
      </button>

      {open && (
        <div className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-(--border) bg-(--surface-elevated) shadow-xl shadow-black/10">
          <div className="flex items-center gap-2 border-b border-(--border) p-2">
            <div className="relative flex-1">
              <Search
                size={14}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
              />
              <input
                autoFocus
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Lọc theo số, tiêu đề, nội dung…"
                className="h-8 w-full rounded-md border border-(--border) bg-(--surface) pl-8 pr-2 text-xs outline-none focus:border-(--accent)"
              />
            </div>
            <button
              type="button"
              onClick={() => setOnlyCited((value) => !value)}
              className={`h-8 shrink-0 rounded-md border px-2 text-xs font-medium transition ${
                onlyCited
                  ? "border-(--accent) bg-(--accent-light) text-(--accent)"
                  : "border-(--border) text-(--text-secondary) hover:bg-(--hover-bg)"
              }`}
            >
              {markedFilterLabel}
            </button>
          </div>
          <ul role="listbox" className="max-h-72 overflow-y-auto p-1">
            {visible.length === 0 && (
              <li className="px-3 py-6 text-center text-xs text-(--text-tertiary)">
                Không có đoạn phù hợp
              </li>
            )}
            {visible.map((chunk) => {
              const selected = chunk.chunkIndex === currentIndex;
              const refs = citedIndexes.get(chunk.chunkIndex);
              return (
                <li key={chunk.chunkId}>
                  <button
                    ref={selected ? activeRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelect(chunk.chunkIndex);
                      setOpen(false);
                    }}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                      selected ? "bg-(--accent-light)" : "hover:bg-(--hover-bg)"
                    }`}
                  >
                    <span
                      className={`mt-0.5 w-7 shrink-0 text-right font-mono text-xs ${
                        selected ? "text-(--accent)" : "text-(--text-tertiary)"
                      }`}
                    >
                      {chunk.chunkIndex + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-(--text)">
                        {chunk.heading || `Đoạn ${chunk.chunkIndex + 1}`}
                      </span>
                      <span className="line-clamp-1 text-xs text-(--text-secondary)">
                        {chunk.preview}
                      </span>
                    </span>
                    {refs && (
                      <span className="flex shrink-0 gap-0.5">
                        {refs.map((ref) => (
                          <span
                            key={ref}
                            className="rounded bg-(--accent) px-1 font-mono text-[10px] font-semibold text-(--accent-fg)"
                          >
                            {ref}
                          </span>
                        ))}
                      </span>
                    )}
                    {selected && <Check size={14} className="mt-0.5 shrink-0 text-(--accent)" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}


/* ------------------------------------------------------------------ */
/* Source panel                                                        */
/* ------------------------------------------------------------------ */

/** One place in a document the panel can jump to (a citation, a conflict side…). */
export type SourceRef = {
  key: string;
  /** Short tab label: "#3", "Bên A"… */
  label: string;
  sourceId: string;
  /** null = open the document at its first chunk. */
  chunkId: string | null;
  title: string;
};

type ChunkOutline = {
  chunkId: string;
  chunkIndex: number;
  heading: string | null;
  preview: string;
};

type ChunkDetail = {
  chunkId: string;
  title: string;
  heading: string | null;
  chunkIndex: number;
  content: string;
  pageStart?: number | null;
  pageEnd?: number | null;
};

/**
 * The right-hand source viewer shared by Hỏi đáp and Chất lượng dữ liệu:
 * resizable, tabs for the related references, chunk picker with prev/next,
 * search inside the chunk with match navigation.
 */
export function SourcePanel({
  refs,
  active,
  onSelectRef,
  onClose,
  markText = (ref) => `Được trích dẫn [${ref.label}]`,
  markedFilterLabel = "Chỉ trích dẫn",
  storageKey = "chat.sourceWidth",
}: {
  refs: SourceRef[];
  active: SourceRef;
  onSelectRef: (ref: SourceRef) => void;
  onClose: () => void;
  /** Badge on a chunk that one of `refs` points at. */
  markText?: (ref: SourceRef) => string;
  markedFilterLabel?: string;
  storageKey?: string;
}) {
  const panel = useResizableWidth(storageKey, 460, 340, 820, "left");
  const [outline, setOutline] = useState<ChunkOutline[]>([]);
  const [outlineLoading, setOutlineLoading] = useState(false);
  const [chunk, setChunk] = useState<ChunkDetail>();
  const [chunkLoading, setChunkLoading] = useState(false);
  const [chunkError, setChunkError] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const searchMatchRefs = useRef<HTMLElement[]>([]);
  const outlineCache = useRef(new Map<string, ChunkOutline[]>());
  const chunkRequest = useRef(0);
  const shownSource = useRef<string | null>(null);

  function resetSearch() {
    setSearchTerm("");
    setSearchMatchIndex(0);
    searchMatchRefs.current = [];
  }

  const loadOutline = useCallback(async (sourceId: string) => {
    const cached = outlineCache.current.get(sourceId);
    if (cached) {
      setOutline(cached);
      return cached;
    }
    setOutline([]);
    setOutlineLoading(true);
    try {
      const res = await fetch(`/api/documents/${sourceId}/chunks`);
      const json = (await res.json()) as { chunks?: ChunkOutline[] };
      if (res.ok && json.chunks) {
        outlineCache.current.set(sourceId, json.chunks);
        setOutline(json.chunks);
        return json.chunks;
      }
    } catch (requestError) {
      console.error(requestError);
    } finally {
      setOutlineLoading(false);
    }
    return [];
  }, []);

  const loadChunk = useCallback(async (url: string, pick: (json: Record<string, unknown>) => unknown) => {
    const requestId = ++chunkRequest.current;
    setChunkLoading(true);
    setChunkError("");
    resetSearch();
    try {
      const res = await fetch(url);
      const json = (await res.json()) as Record<string, unknown>;
      const detail = pick(json) as ChunkDetail | undefined;
      if (!res.ok || !detail) {
        throw new Error((json.error as string) ?? "Không thể tải đoạn trích dẫn.");
      }
      if (requestId === chunkRequest.current) setChunk(detail);
    } catch (requestError) {
      if (requestId === chunkRequest.current) {
        setChunkError(
          requestError instanceof Error ? requestError.message : "Không thể tải đoạn trích dẫn.",
        );
      }
    } finally {
      if (requestId === chunkRequest.current) setChunkLoading(false);
    }
  }, []);

  // Open the active reference whenever it changes.
  useEffect(() => {
    const sameSource = shownSource.current === active.sourceId;
    shownSource.current = active.sourceId;
    const outlineReady = sameSource ? Promise.resolve(outlineCache.current.get(active.sourceId) ?? []) : loadOutline(active.sourceId);
    if (active.chunkId) {
      void loadChunk(`/api/chat/citations/${active.chunkId}`, (json) => json.context);
    } else {
      void outlineReady.then((items) =>
        loadChunk(`/api/documents/${active.sourceId}/chunks?index=${items[0]?.chunkIndex ?? 0}`, (json) => json.chunk),
      );
    }
  }, [active.key, active.sourceId, active.chunkId, loadOutline, loadChunk]);

  function selectChunkIndex(index: number) {
    void loadChunk(`/api/documents/${active.sourceId}/chunks?index=${index}`, (json) => json.chunk);
  }

  // chunkIndex -> labels of the references that point at it (same document only)
  const citedIndexes = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const ref of refs) {
      if (ref.sourceId !== active.sourceId || !ref.chunkId) continue;
      const entry = outline.find((item) => item.chunkId === ref.chunkId);
      if (!entry) continue;
      map.set(entry.chunkIndex, [...(map.get(entry.chunkIndex) ?? []), ref.label]);
    }
    return map;
  }, [active.sourceId, refs, outline]);

  const trimmedSearch = searchTerm.trim();
  const searchMatchCount =
    chunk && trimmedSearch
      ? chunk.content.match(new RegExp(escapeRegExp(trimmedSearch), "gi"))?.length ?? 0
      : 0;

  useEffect(() => {
    if (searchMatchCount > 0) {
      searchMatchRefs.current[searchMatchIndex]?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    }
  }, [searchMatchCount, searchMatchIndex]);

  const viewingRef = chunk && refs.find((r) => r.chunkId === chunk.chunkId);

  return (
    <aside
      style={{ width: `min(${panel.width}px, 100vw)` }}
      className="fixed inset-y-0 right-0 z-40 flex shrink-0 flex-col border-l border-(--border) bg-(--surface) shadow-2xl lg:relative lg:z-auto lg:shadow-none"
    >
      <ResizeHandle
        side="left"
        dragging={panel.dragging}
        onPointerDown={panel.onPointerDown}
        onDoubleClick={panel.reset}
      />

      {/* Header */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-(--border) px-4">
        <div className="flex min-w-0 items-center gap-2">
          <FileText size={16} className="shrink-0 text-(--accent)" />
          <h3 className="truncate text-sm font-semibold text-(--text)" title={active.title}>
            {chunk?.title ?? active.title}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <a
            href={`/documents/${active.sourceId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md p-1.5 text-(--text-secondary) hover:bg-(--hover-bg) hover:text-(--accent)"
            title="Mở tài liệu đầy đủ"
          >
            <ExternalLink size={16} />
          </a>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-(--text-secondary) hover:bg-(--hover-bg)"
            title="Đóng"
          >
            <X size={17} />
          </button>
        </div>
      </div>

      {/* Reference tabs */}
      {refs.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-(--border) px-3 py-2">
          {refs.map((ref) => {
            const selected = viewingRef ? viewingRef.key === ref.key : active.key === ref.key;
            return (
              <button
                key={ref.key}
                type="button"
                onClick={() => onSelectRef(ref)}
                title={ref.title}
                className={`shrink-0 rounded-md px-2 py-1 font-mono text-xs font-semibold transition ${
                  selected
                    ? "bg-(--accent) text-(--accent-fg)"
                    : "bg-(--surface-elevated) text-(--text-secondary) hover:bg-(--accent-light) hover:text-(--accent)"
                }`}
              >
                {ref.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Chunk picker + search */}
      <div className="shrink-0 space-y-2 border-b border-(--border) p-3">
        {outlineLoading ? (
          <div className="flex h-9 items-center gap-2 px-1 text-xs text-(--text-tertiary)">
            <LoaderCircle size={14} className="animate-spin" /> Đang tải mục lục…
          </div>
        ) : outline.length > 0 ? (
          <ChunkPicker
            outline={outline}
            currentIndex={chunk?.chunkIndex}
            citedIndexes={citedIndexes}
            loading={chunkLoading}
            onSelect={selectChunkIndex}
            markedFilterLabel={markedFilterLabel}
          />
        ) : null}

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
            size={14}
          />
          <input
            type="search"
            placeholder="Tìm trong đoạn…"
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              setSearchMatchIndex(0);
              searchMatchRefs.current = [];
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (!searchMatchCount) return;
              setSearchMatchIndex((current) =>
                e.shiftKey
                  ? (current - 1 + searchMatchCount) % searchMatchCount
                  : (current + 1) % searchMatchCount,
              );
            }}
            className="h-8 w-full rounded-md border border-(--border) bg-(--surface-elevated) pl-8 pr-24 text-xs outline-none transition focus:border-(--accent)"
          />
          {trimmedSearch && (
            <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 text-[11px] text-(--text-secondary)">
              <span className="px-1">
                {searchMatchCount ? `${searchMatchIndex + 1}/${searchMatchCount}` : "0"}
              </span>
              <button
                type="button"
                disabled={!searchMatchCount}
                onClick={() =>
                  setSearchMatchIndex((c) => (c - 1 + searchMatchCount) % searchMatchCount)
                }
                className="rounded p-0.5 hover:bg-(--hover-bg) disabled:opacity-40"
              >
                <ChevronUp size={13} />
              </button>
              <button
                type="button"
                disabled={!searchMatchCount}
                onClick={() => setSearchMatchIndex((c) => (c + 1) % searchMatchCount)}
                className="rounded p-0.5 hover:bg-(--hover-bg) disabled:opacity-40"
              >
                <ChevronDown size={13} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {chunkLoading && !chunk ? (
          <div className="flex h-full items-center justify-center">
            <LoaderCircle className="animate-spin text-(--accent)" size={26} />
          </div>
        ) : chunkError ? (
          <div className="rounded-lg border border-(--danger) bg-(--danger-light) p-3 text-sm text-(--danger)">
            {chunkError}
          </div>
        ) : chunk ? (
          <div className={`space-y-3 transition-opacity ${chunkLoading ? "opacity-50" : ""}`}>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-md bg-(--surface-elevated) px-2 py-0.5 font-mono text-(--text-secondary)">
                Đoạn {chunk.chunkIndex + 1}
              </span>
              {chunk.pageStart && (
                <span className="rounded-md bg-(--surface-elevated) px-2 py-0.5 text-(--text-secondary)">
                  {pageLabel({ pageStart: chunk.pageStart, pageEnd: chunk.pageEnd ?? undefined })}
                </span>
              )}
              {viewingRef ? (
                <span className="rounded-md bg-(--accent-light) px-2 py-0.5 font-medium text-(--accent)">
                  {markText(viewingRef)}
                </span>
              ) : (
                <span className="rounded-md bg-(--surface-elevated) px-2 py-0.5 text-(--text-tertiary)">
                  Ngữ cảnh lân cận
                </span>
              )}
            </div>
            {chunk.heading && (
              <h4 className="text-base font-semibold leading-snug text-(--text)">
                {chunk.heading}
              </h4>
            )}
            <div
              className={`whitespace-pre-wrap rounded-lg border-l-2 py-1 pl-4 text-sm leading-7 text-(--text) ${
                viewingRef ? "border-(--accent)" : "border-(--border)"
              }`}
            >
              {trimmedSearch
                ? (() => {
                    let matchIndex = 0;
                    return chunk.content
                      .split(new RegExp(`(${escapeRegExp(trimmedSearch)})`, "gi"))
                      .map((part, index) => {
                        if (part.toLowerCase() !== trimmedSearch.toLowerCase()) return part;
                        const currentMatchIndex = matchIndex++;
                        return (
                          <mark
                            key={`match-${index}`}
                            ref={(element) => {
                              if (element) searchMatchRefs.current[currentMatchIndex] = element;
                            }}
                            className={`rounded px-0.5 text-(--text) ${
                              currentMatchIndex === searchMatchIndex
                                ? "bg-(--warning)"
                                : "bg-(--warning-light)"
                            }`}
                          >
                            {part}
                          </mark>
                        );
                      });
                  })()
                : chunk.content}
            </div>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
