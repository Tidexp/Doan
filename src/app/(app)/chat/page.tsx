"use client";

import {
  FormEvent,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  LoaderCircle,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import {
  pageLabel,
  ResizeHandle,
  SourcePanel,
  useResizableWidth,
  type SourceRef,
} from "@/components/source-panel";

type Citation = {
  referenceNumber?: number;
  sourceId: string;
  chunkId: string;
  title: string;
  snippet: string;
  pageStart?: number;
  pageEnd?: number;
};

type Feedback = 1 | -1 | null;

type ChatItem = {
  id?: string;
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  route?: string;
  feedback?: Feedback;
  /** True while the answer is still streaming in. */
  streaming?: boolean;
};

type StreamEvent =
  /** Sent twice: once the question is stored, and again (with the route) once the sources are found. */
  | { type: "meta"; conversationId: string; route?: string; searchQuery?: string }
  | { type: "delta"; text: string }
  | {
      type: "done";
      conversationId: string;
      messageId?: string;
      answer: string;
      citations: Citation[];
      route: string;
      stopped?: boolean;
    }
  | { type: "error"; error: string };

type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  isPinned: boolean;
};

type ContextSource = { id: string; title: string };

type StoredMessage = {
  id: string;
  role: string;
  content: string;
  citations?: Citation[] | null;
  feedback?: Feedback;
};

function citationRef(citation: Citation): SourceRef {
  return {
    key: `#${citation.referenceNumber}`,
    label: `#${citation.referenceNumber}`,
    sourceId: citation.sourceId,
    chunkId: citation.chunkId,
    title: citation.title,
  };
}

/** The citation currently shown in the source panel. */
type ActiveSource = {
  messageIndex: number;
  citation: Citation;
};

const CITATION_PATTERN = /\[(#\d+(?:\s*[,;]\s*#?\d+)*)\]/g;

/** Give every citation a stable reference number (old messages may lack one). */
function withReferenceNumbers(content: string, citations: Citation[] = []) {
  const cited = [
    ...new Set(
      [...content.matchAll(/#(\d+)/g)].map((match) => Number(match[1])),
    ),
  ].sort((a, b) => a - b);
  return citations.map((citation, index) => ({
    ...citation,
    referenceNumber:
      citation.referenceNumber ?? cited[index] ?? index + 1,
  }));
}

/* ------------------------------------------------------------------ */
/* Answer text with clickable [#n] markers                             */
/* ------------------------------------------------------------------ */

/** Minimal Markdown for model answers: headings, bullets, **bold**, `code`. */
function renderMarkdownText(text: string, key: string): ReactNode[] {
  const normalized = text
    .replace(/(^|\n)[ \t]*[*-][ \t]+/g, "$1• ")
    .replace(/(^|\n)#{1,6}[ \t]+([^\n]+)/g, "$1**$2**");
  return normalized.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={`${key}-${i}`} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={`${key}-${i}`} className="rounded bg-(--surface-elevated) px-1 font-mono text-[13px]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

function AnswerText({
  content,
  citations,
  activeRef,
  onCite,
}: {
  content: string;
  citations: Citation[];
  activeRef?: number;
  onCite: (citation: Citation) => void;
}) {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of content.matchAll(CITATION_PATTERN)) {
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(...renderMarkdownText(content.slice(cursor, start), `t${cursor}`));
    const numbers = [...match[1].matchAll(/\d+/g)].map((m) => Number(m[0]));
    nodes.push(
      <span key={`cite-${start}`} className="whitespace-nowrap">
        {numbers.map((number) => {
          const citation = citations.find((c) => c.referenceNumber === number);
          if (!citation) {
            return (
              <span
                key={number}
                className="mx-0.5 align-super text-[10px] text-(--text-tertiary)"
              >
                #{number}
              </span>
            );
          }
          const active = activeRef === number;
          return (
            <button
              key={number}
              type="button"
              onClick={() => onCite(citation)}
              title={`${citation.title}\n\n${citation.snippet}`}
              className={`mx-0.5 inline-flex h-[18px] min-w-[22px] -translate-y-0.5 items-center justify-center rounded-md px-1 align-middle font-mono text-[11px] font-semibold transition ${
                active
                  ? "bg-(--accent) text-(--accent-fg)"
                  : "bg-(--accent-light) text-(--accent) hover:bg-(--accent) hover:text-(--accent-fg)"
              }`}
            >
              {number}
            </button>
          );
        })}
      </span>,
    );
    cursor = start + match[0].length;
  }
  if (cursor < content.length) nodes.push(...renderMarkdownText(content.slice(cursor), `t${cursor}`));

  return (
    <div className="whitespace-pre-wrap text-[15px] leading-7 text-(--text)">
      {nodes}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Chunk picker dropdown                                               */
/* ------------------------------------------------------------------ */

function ActionButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      className={`rounded-md p-1.5 transition hover:bg-(--hover-bg) disabled:opacity-40 ${
        pressed ? "text-(--accent)" : "text-(--text-tertiary) hover:text-(--text)"
      }`}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function ChatPage() {
  const [question, setQuestion] = useState("");
  const [items, setItems] = useState<ChatItem[]>([]);
  const [conversationId, setConversationId] = useState<string>();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [contextSources, setContextSources] = useState<ContextSource[]>([]);
  const [selectedContextSourceIds, setSelectedContextSourceIds] = useState<string[]>([]);
  const [contextDialogOpen, setContextDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const conversationRef = useRef<HTMLDivElement>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  const [showHistory, setShowHistory] = useState(true);
  const [historyFilter, setHistoryFilter] = useState("");
  const [editingConversationId, setEditingConversationId] = useState<string>();
  const [titleDraft, setTitleDraft] = useState("");
  const [copiedKey, setCopiedKey] = useState<string>();
  const streamAbort = useRef<AbortController | null>(null);

  // Source panel state
  const [active, setActive] = useState<ActiveSource>();
  const historyPanel = useResizableWidth("chat.historyWidth", 288, 220, 480, "right");

  /* ---------------- conversations ---------------- */

  const refreshConversations = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await fetch("/api/chat");
      const json = (await res.json()) as {
        conversations?: ConversationSummary[];
        error?: string;
      };
      if (!res.ok) throw new Error(json.error ?? "Không thể tải lịch sử trò chuyện.");
      setConversations(json.conversations ?? []);
    } catch (requestError) {
      console.error(requestError);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/chat/sources");
        const json = (await res.json()) as { sources?: ContextSource[]; error?: string };
        if (!res.ok) throw new Error(json.error ?? "Không thể tải danh sách tài liệu.");
        setContextSources(json.sources ?? []);
      } catch (requestError) {
        console.error(requestError);
      }
    })();
  }, []);

  useEffect(() => {
    conversationRef.current?.scrollTo({
      top: conversationRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [items, loading]);

  function updateConversationUrl(id?: string, replace = false) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("conversation", id);
    else url.searchParams.delete("conversation");
    const method = replace ? "replaceState" : "pushState";
    window.history[method](null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function closeSourcePanel() {
    setActive(undefined);
  }

  async function openConversation(id: string, updateUrl = true) {
    if (loading) return;
    setError("");
    try {
      const res = await fetch(`/api/chat/${id}`);
      const json = (await res.json()) as { messages?: StoredMessage[]; error?: string };
      if (!res.ok) throw new Error(json.error ?? "Không thể mở cuộc trò chuyện.");
      const restoredItems = (json.messages ?? []).flatMap((message) => {
        if (message.role !== "user" && message.role !== "assistant") return [];
        return [
          {
            id: message.id,
            role: message.role,
            content: message.content,
            citations: withReferenceNumbers(message.content, message.citations ?? []),
            feedback: message.feedback ?? null,
          } satisfies ChatItem,
        ];
      });
      setConversationId(id);
      setItems(restoredItems);
      setQuestion("");
      closeSourcePanel();
      if (updateUrl) updateConversationUrl(id);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Không thể mở cuộc trò chuyện.",
      );
    }
  }

  useEffect(() => {
    const initialConversationId = new URLSearchParams(window.location.search).get(
      "conversation",
    );
    if (initialConversationId) void openConversation(initialConversationId, false);

    const restoreFromUrl = () => {
      const id = new URLSearchParams(window.location.search).get("conversation");
      if (id) {
        void openConversation(id, false);
      } else {
        setConversationId(undefined);
        setItems([]);
        setQuestion("");
        closeSourcePanel();
      }
    };
    window.addEventListener("popstate", restoreFromUrl);
    return () => window.removeEventListener("popstate", restoreFromUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function deleteConversation(conversation: ConversationSummary) {
    if (!window.confirm(`Xóa "${conversation.title}"?`)) return;
    setError("");
    try {
      const res = await fetch(`/api/chat/${conversation.id}`, { method: "DELETE" });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Không thể xóa cuộc trò chuyện.");
      setConversations((current) => current.filter((item) => item.id !== conversation.id));
      if (conversationId === conversation.id) {
        setConversationId(undefined);
        setItems([]);
        setQuestion("");
        closeSourcePanel();
        updateConversationUrl(undefined, true);
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Không thể xóa cuộc trò chuyện.",
      );
    }
  }

  async function updateConversationTitle(id: string, title: string) {
    setError("");
    try {
      const res = await fetch(`/api/chat/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const json = (await res.json()) as { conversation?: ConversationSummary; error?: string };
      if (!res.ok || !json.conversation) {
        throw new Error(json.error ?? "Không thể đổi tên cuộc trò chuyện.");
      }
      setConversations((current) =>
        current.map((conversation) => (conversation.id === id ? json.conversation! : conversation)),
      );
      setEditingConversationId(undefined);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Không thể đổi tên cuộc trò chuyện.",
      );
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const q = question.trim();
    if (!q || loading) return;
    setQuestion("");
    setItems((prev) => [...prev, { role: "user", content: q }]);
    await ask(q);
  }

  /** Regenerate the last answer by re-asking the question before it. */
  async function retryLast() {
    if (loading) return;
    const lastUser = items.findLastIndex((item) => item.role === "user");
    if (lastUser < 0) return;
    const q = items[lastUser].content;
    if (active && active.messageIndex > lastUser) closeSourcePanel();
    setItems((prev) => prev.slice(0, lastUser + 1));
    await ask(q);
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((current) => (current === key ? undefined : current)), 1500);
    } catch {
      setError("Không thể sao chép vào clipboard.");
    }
  }

  function editQuestion(text: string) {
    setQuestion(text);
    requestAnimationFrame(() => {
      const el = questionRef.current;
      el?.focus();
      el?.setSelectionRange(text.length, text.length);
    });
  }

  function stopAnswer() {
    streamAbort.current?.abort();
  }

  async function sendFeedback(index: number, value: 1 | -1) {
    const item = items[index];
    if (!item?.id) return;
    const next: Feedback = item.feedback === value ? null : value;
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, feedback: next } : it)));
    try {
      const res = await fetch(`/api/chat/messages/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: next }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setItems((prev) =>
        prev.map((it, i) => (i === index ? { ...it, feedback: item.feedback ?? null } : it)),
      );
      setError("Không thể lưu đánh giá.");
    }
  }

  async function ask(q: string) {
    setError("");
    setLoading(true);
    const controller = new AbortController();
    streamAbort.current = controller;

    // Patch the trailing assistant placeholder in place.
    const patchLast = (patch: Partial<ChatItem> | ((item: ChatItem) => Partial<ChatItem>)) =>
      setItems((prev) => {
        const last = prev[prev.length - 1];
        if (!last || last.role !== "assistant" || !last.streaming) return prev;
        const delta = typeof patch === "function" ? patch(last) : patch;
        return [...prev.slice(0, -1), { ...last, ...delta }];
      });

    setItems((prev) => [...prev, { role: "assistant", content: "", streaming: true }]);
    let finished = false;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          conversationId,
          stream: true,
          ...(selectedContextSourceIds.length
            ? { contextSourceIds: selectedContextSourceIds }
            : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? "Không thể trả lời câu hỏi này.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const raw = buffer.slice(0, boundary).trim();
          buffer = buffer.slice(boundary + 2);
          if (!raw.startsWith("data:")) continue;
          const event = JSON.parse(raw.slice(5)) as StreamEvent;
          if (event.type === "meta") {
            setConversationId(event.conversationId);
            updateConversationUrl(event.conversationId, true);
            patchLast({ route: event.route });
          } else if (event.type === "delta") {
            patchLast((item) => ({ content: item.content + event.text }));
          } else if (event.type === "done") {
            finished = true;
            setConversationId(event.conversationId);
            patchLast({
              id: event.messageId,
              content: event.answer,
              citations: withReferenceNumbers(event.answer, event.citations),
              route: event.route,
              feedback: null,
              streaming: false,
            });
          } else if (event.type === "error") {
            throw new Error(event.error);
          }
        }
      }
    } catch (requestError) {
      if (!controller.signal.aborted) {
        setError(
          requestError instanceof Error ? requestError.message : "Đã xảy ra lỗi khi gửi câu hỏi.",
        );
      }
    } finally {
      if (!finished) {
        // Drop an empty placeholder; keep partial text if the user stopped mid-answer.
        setItems((prev) => {
          const last = prev[prev.length - 1];
          if (!last?.streaming) return prev;
          return last.content.trim()
            ? [...prev.slice(0, -1), { ...last, streaming: false }]
            : prev.slice(0, -1);
        });
      }
      // Also after a failure: the question is stored, in a new conversation if it was the first.
      void refreshConversations();
      streamAbort.current = null;
      setLoading(false);
    }
  }

  function startNewChat() {
    if (loading) return;
    setItems([]);
    setConversationId(undefined);
    updateConversationUrl(undefined);
    setQuestion("");
    setError("");
    closeSourcePanel();
    questionRef.current?.focus();
  }

  /* ---------------- source panel ---------------- */

  function openCitation(messageIndex: number, citation: Citation) {
    setActive({ messageIndex, citation });
  }

  const activeCitations = useMemo(
    () => (active ? items[active.messageIndex]?.citations ?? [] : []),
    [active, items],
  );

  const sourceRefs = useMemo(() => activeCitations.map(citationRef), [activeCitations]);

  const filteredConversations = conversations.filter((conversation) =>
    conversation.title.toLowerCase().includes(historyFilter.trim().toLowerCase()),
  );

  /* ---------------- render ---------------- */

  return (
    <div className="flex h-full min-h-0">
      {/* History sidebar */}
      <aside
        style={{ width: showHistory ? historyPanel.width : 56 }}
        className={`relative hidden shrink-0 flex-col border-r border-(--border) bg-(--surface) md:flex ${
          historyPanel.dragging ? "" : "transition-[width] duration-200"
        }`}
      >
        <div
          className={`flex h-14 items-center gap-2 border-b border-(--border) px-3 ${
            showHistory ? "justify-between" : "justify-center"
          }`}
        >
          {showHistory && (
            <span className="truncate text-sm font-semibold text-(--text)">Lịch sử</span>
          )}
          <div className="flex items-center gap-1">
            {showHistory && (
              <button
                type="button"
                onClick={startNewChat}
                disabled={loading}
                className="rounded-md p-1.5 text-(--text-secondary) hover:bg-(--hover-bg) hover:text-(--accent)"
                title="Trò chuyện mới"
              >
                <Plus size={18} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowHistory((value) => !value)}
              className="rounded-md p-1.5 text-(--text-secondary) hover:bg-(--hover-bg)"
              title={showHistory ? "Thu gọn" : "Mở rộng"}
            >
              {showHistory ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
            </button>
          </div>
        </div>

        {showHistory ? (
          <>
            <div className="p-3 pb-1">
              <div className="relative">
                <Search
                  size={14}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-(--text-tertiary)"
                />
                <input
                  value={historyFilter}
                  onChange={(event) => setHistoryFilter(event.target.value)}
                  placeholder="Tìm cuộc trò chuyện"
                  className="h-8 w-full rounded-md border border-(--border) bg-(--surface-elevated) pl-8 pr-2 text-xs outline-none focus:border-(--accent)"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {historyLoading ? (
                <div className="flex justify-center py-8">
                  <LoaderCircle className="animate-spin text-(--text-tertiary)" size={22} />
                </div>
              ) : filteredConversations.length === 0 ? (
                <div className="py-10 text-center">
                  <MessageSquare className="mx-auto mb-2 text-(--text-tertiary)" size={28} />
                  <p className="text-xs text-(--text-secondary)">
                    {conversations.length ? "Không tìm thấy" : "Chưa có cuộc trò chuyện"}
                  </p>
                </div>
              ) : (
                <ul className="space-y-0.5">
                  {filteredConversations.map((conversation) => {
                    const isEditing = editingConversationId === conversation.id;
                    const isActive = conversationId === conversation.id;
                    return (
                      <li
                        key={conversation.id}
                        className={`group relative rounded-lg transition ${
                          isActive ? "bg-(--accent-light)" : "hover:bg-(--hover-bg)"
                        }`}
                      >
                        {isEditing ? (
                          <form
                            className="flex items-center gap-1 p-1.5"
                            onSubmit={(event) => {
                              event.preventDefault();
                              const title = titleDraft.trim();
                              if (title) void updateConversationTitle(conversation.id, title);
                            }}
                          >
                            <input
                              autoFocus
                              maxLength={80}
                              required
                              value={titleDraft}
                              onChange={(event) => setTitleDraft(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Escape") setEditingConversationId(undefined);
                              }}
                              className="min-w-0 flex-1 rounded border border-(--border) bg-(--surface-elevated) px-2 py-1 text-sm outline-none focus:border-(--accent)"
                            />
                            <button
                              type="submit"
                              className="rounded p-1 hover:bg-(--success-light) hover:text-(--success)"
                            >
                              <Check size={15} />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingConversationId(undefined)}
                              className="rounded p-1 hover:bg-(--danger-light) hover:text-(--danger)"
                            >
                              <X size={15} />
                            </button>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => void openConversation(conversation.id)}
                              className="w-full px-3 py-2 pr-16 text-left"
                            >
                              <p
                                className={`truncate text-sm ${
                                  isActive ? "font-semibold text-(--accent)" : "text-(--text)"
                                }`}
                              >
                                {conversation.title}
                              </p>
                              <p className="mt-0.5 text-[11px] text-(--text-tertiary)">
                                {new Date(conversation.createdAt).toLocaleDateString("vi-VN", {
                                  day: "numeric",
                                  month: "short",
                                  year: "numeric",
                                })}
                              </p>
                            </button>
                            <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={() => {
                                  setTitleDraft(conversation.title);
                                  setEditingConversationId(conversation.id);
                                }}
                                className="rounded p-1 text-(--text-secondary) hover:bg-(--surface-elevated) hover:text-(--accent)"
                                title="Đổi tên"
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => void deleteConversation(conversation)}
                                className="rounded p-1 text-(--text-secondary) hover:bg-(--surface-elevated) hover:text-(--danger)"
                                title="Xóa"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            <ResizeHandle
              side="right"
              dragging={historyPanel.dragging}
              onPointerDown={historyPanel.onPointerDown}
              onDoubleClick={historyPanel.reset}
            />
          </>
        ) : (
          <div className="flex flex-col items-center gap-1 p-2">
            <button
              type="button"
              onClick={startNewChat}
              disabled={loading}
              className="rounded-lg p-2 text-(--text-secondary) hover:bg-(--hover-bg) hover:text-(--accent)"
              title="Trò chuyện mới"
            >
              <Plus size={18} />
            </button>
            {conversations.slice(0, 10).map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                onClick={() => void openConversation(conversation.id)}
                className={`rounded-lg p-2 transition ${
                  conversationId === conversation.id
                    ? "bg-(--accent-light) text-(--accent)"
                    : "text-(--text-secondary) hover:bg-(--hover-bg)"
                }`}
                title={conversation.title}
              >
                <MessageSquare size={17} />
              </button>
            ))}
          </div>
        )}
      </aside>

      {/* Main chat column */}
      <section className="flex min-w-0 flex-1 flex-col bg-(--bg)">
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-(--border) bg-(--surface) px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <Sparkles size={18} className="shrink-0 text-(--accent)" />
            <h1 className="truncate text-sm font-semibold text-(--text)">
              {conversations.find((c) => c.id === conversationId)?.title ?? "Hỏi đáp tri thức"}
            </h1>
          </div>
          <button
            type="button"
            onClick={startNewChat}
            disabled={loading}
            className="flex items-center gap-1.5 rounded-lg border border-(--border) px-3 py-1.5 text-xs font-medium text-(--text-secondary) transition hover:border-(--accent) hover:text-(--accent) md:hidden"
          >
            <Plus size={14} /> Mới
          </button>
        </header>

        <main ref={conversationRef} className="min-h-0 flex-1 overflow-y-auto">
          {items.length === 0 ? (
            <div className="flex h-full items-center justify-center px-6">
              <div className="max-w-xl text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-(--accent-light)">
                  <Sparkles className="text-(--accent)" size={26} />
                </div>
                <h2 className="mt-5 text-2xl font-semibold tracking-tight text-(--text)">
                  Hỏi về tài liệu doanh nghiệp
                </h2>
                <p className="mt-2 text-sm leading-6 text-(--text-secondary)">
                  Đặt câu hỏi về chính sách, quy trình hoặc hệ thống. Bấm vào số trích dẫn
                  trong câu trả lời để xem đúng đoạn tài liệu gốc.
                </p>
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-6">
              {items.map((item, index) =>
                item.role === "user" ? (
                  <div key={index} className="group flex flex-col items-end gap-1">
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-(--text) px-4 py-2.5 text-(--surface)">
                      <p className="whitespace-pre-wrap text-[15px] leading-6">{item.content}</p>
                    </div>
                    <div className="flex gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
                      <ActionButton
                        label={copiedKey === `u${index}` ? "Đã sao chép" : "Sao chép"}
                        onClick={() => void copyText(`u${index}`, item.content)}
                      >
                        {copiedKey === `u${index}` ? <Check size={14} /> : <Copy size={14} />}
                      </ActionButton>
                      <ActionButton
                        label="Sửa và gửi lại"
                        disabled={loading}
                        onClick={() => editQuestion(item.content)}
                      >
                        <Pencil size={14} />
                      </ActionButton>
                    </div>
                  </div>
                ) : (
                  <article key={index} className="flex gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-(--accent) text-(--accent-fg)">
                      <Sparkles size={14} />
                    </div>
                    <div className="min-w-0 flex-1 space-y-3">
                      <AnswerText
                        content={item.content}
                        citations={item.citations ?? []}
                        activeRef={
                          active?.messageIndex === index
                            ? active.citation.referenceNumber
                            : undefined
                        }
                        onCite={(citation) => openCitation(index, citation)}
                      />

                      {item.streaming && !item.content && (
                        <div className="flex items-center gap-2 text-sm text-(--text-secondary)">
                          <LoaderCircle className="animate-spin text-(--accent)" size={16} />
                          Đang tìm kiếm trong tài liệu…
                        </div>
                      )}

                      {!item.streaming && (
                      <div className="-ml-1.5 flex items-center gap-0.5">
                        <ActionButton
                          label={copiedKey === `a${index}` ? "Đã sao chép" : "Sao chép"}
                          onClick={() => void copyText(`a${index}`, item.content)}
                        >
                          {copiedKey === `a${index}` ? <Check size={14} /> : <Copy size={14} />}
                        </ActionButton>
                        {index === items.length - 1 && (
                          <ActionButton
                            label="Tạo lại câu trả lời"
                            disabled={loading}
                            onClick={() => void retryLast()}
                          >
                            <RotateCcw size={14} />
                          </ActionButton>
                        )}
                        {item.citations?.[0] && (
                          <ActionButton
                            label="Xem nguồn"
                            onClick={() => openCitation(index, item.citations![0])}
                          >
                            <BookOpen size={14} />
                          </ActionButton>
                        )}
                        {item.id && (
                          <>
                            <span className="mx-1 h-4 w-px bg-(--border)" aria-hidden />
                            <ActionButton
                              label="Câu trả lời hữu ích"
                              pressed={item.feedback === 1}
                              onClick={() => void sendFeedback(index, 1)}
                            >
                              <ThumbsUp size={14} />
                            </ActionButton>
                            <ActionButton
                              label="Câu trả lời chưa tốt"
                              pressed={item.feedback === -1}
                              onClick={() => void sendFeedback(index, -1)}
                            >
                              <ThumbsDown size={14} />
                            </ActionButton>
                          </>
                        )}
                      </div>
                      )}

                      {!item.streaming && (item.citations?.length || item.route) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {item.citations?.map((citation) => {
                            const isActive =
                              active?.messageIndex === index &&
                              active.citation.referenceNumber === citation.referenceNumber;
                            return (
                              <button
                                key={`${citation.chunkId}-${citation.referenceNumber}`}
                                type="button"
                                onClick={() => openCitation(index, citation)}
                                title={citation.snippet}
                                className={`flex max-w-[240px] items-center gap-1.5 rounded-full border py-1 pl-1 pr-2.5 text-xs transition ${
                                  isActive
                                    ? "border-(--accent) bg-(--accent-light) text-(--accent)"
                                    : "border-(--border) bg-(--surface-elevated) text-(--text-secondary) hover:border-(--accent) hover:text-(--text)"
                                }`}
                              >
                                <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-(--accent-light) px-1 font-mono text-[10px] font-semibold text-(--accent)">
                                  {citation.referenceNumber}
                                </span>
                                <span className="truncate">{citation.title}</span>
                                {citation.pageStart && (
                                  <span className="shrink-0 text-(--text-tertiary)">
                                    · {pageLabel(citation)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                          {item.route && (
                            <span className="ml-auto rounded-full bg-(--info-light) px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-(--info)">
                              {item.route}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </article>
                ),
              )}
              {!loading && items[items.length - 1].role === "user" && (
                <div className="flex items-center justify-end gap-3 text-sm text-(--text-secondary)">
                  Câu hỏi này chưa có câu trả lời.
                  <button
                    type="button"
                    onClick={() => void retryLast()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-(--border) px-3 py-1.5 text-xs font-medium transition hover:border-(--accent) hover:text-(--accent)"
                  >
                    <RotateCcw size={13} /> Thử lại
                  </button>
                </div>
              )}
            </div>
          )}
        </main>

        <footer className="shrink-0 px-4 pb-4 sm:px-6">
          <div className="mx-auto max-w-3xl">
            {error && (
              <div className="mb-2 rounded-lg border border-(--danger) bg-(--danger-light) px-3 py-2 text-sm text-(--danger)">
                {error}
              </div>
            )}
            <form
              onSubmit={onSubmit}
              className="rounded-2xl border border-(--border) bg-(--surface-elevated) shadow-sm transition focus-within:border-(--accent)"
            >
              <textarea
                ref={questionRef}
                rows={2}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder="Đặt câu hỏi về tài liệu…"
                disabled={loading}
                className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 text-[15px] outline-none disabled:opacity-50"
              />
              <div className="flex items-center justify-between gap-2 px-2 pb-2">
                <button
                  type="button"
                  onClick={() => setContextDialogOpen(true)}
                  className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-(--text-secondary) transition hover:bg-(--hover-bg) hover:text-(--text)"
                >
                  <BookOpen size={14} />
                  {selectedContextSourceIds.length
                    ? `${selectedContextSourceIds.length} tài liệu`
                    : "Tất cả tài liệu"}
                  <ChevronDown size={12} />
                </button>
                {loading ? (
                  <button
                    type="button"
                    onClick={stopAnswer}
                    className="flex h-9 w-9 items-center justify-center rounded-xl bg-(--text) text-(--surface) transition hover:opacity-85"
                    title="Dừng trả lời"
                    aria-label="Dừng trả lời"
                  >
                    <Square size={14} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!question.trim()}
                    className="flex h-9 w-9 items-center justify-center rounded-xl bg-(--accent) text-(--accent-fg) transition hover:bg-(--accent-hover) disabled:opacity-40"
                    title="Gửi"
                  >
                    <ArrowUp size={18} />
                  </button>
                )}
              </div>
            </form>
            <p className="mt-2 text-center text-[11px] text-(--text-tertiary)">
              AI có thể trả lời sai. Hãy kiểm tra nguồn trích dẫn.
            </p>
          </div>
        </footer>
      </section>

      {/* Source panel */}
      {active && (
        <SourcePanel
          refs={sourceRefs}
          active={sourceRefs.find((ref) => ref.chunkId === active.citation.chunkId) ?? citationRef(active.citation)}
          onSelectRef={(ref) => {
            const citation = activeCitations.find((c) => `#${c.referenceNumber}` === ref.key);
            if (citation) openCitation(active.messageIndex, citation);
          }}
          onClose={closeSourcePanel}
        />
      )}

      {/* Context dialog */}
      {contextDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setContextDialogOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="context-dialog-title"
            className="panel flex max-h-[min(80vh,40rem)] w-full max-w-lg flex-col overflow-hidden"
          >
            <header className="border-b border-(--border) px-5 py-4">
              <h2 id="context-dialog-title" className="font-semibold text-(--text)">
                Chọn tài liệu ngữ cảnh
              </h2>
              <p className="mt-1 text-xs text-(--text-secondary)">
                Chọn một hoặc nhiều tài liệu để giới hạn nội dung trả lời.
              </p>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <label className="mb-2 flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-(--border) px-3 py-3 text-sm hover:bg-(--hover-bg)">
                <input
                  type="checkbox"
                  checked={selectedContextSourceIds.length === 0}
                  onChange={() => setSelectedContextSourceIds([])}
                  className="accent-(--accent)"
                />
                <span className="font-medium">Tất cả tài liệu được phép</span>
              </label>
              {contextSources.length ? (
                <div className="space-y-1">
                  {contextSources.map((source) => (
                    <label
                      key={source.id}
                      className="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm hover:bg-(--hover-bg)"
                    >
                      <input
                        type="checkbox"
                        checked={selectedContextSourceIds.includes(source.id)}
                        onChange={(event) =>
                          setSelectedContextSourceIds((current) =>
                            event.target.checked
                              ? [...current, source.id]
                              : current.filter((id) => id !== source.id),
                          )
                        }
                        className="accent-(--accent)"
                      />
                      <span className="min-w-0 truncate">{source.title}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="px-3 py-6 text-center text-sm text-(--text-secondary)">
                  Không có tài liệu đã xử lý mà bạn được phép xem.
                </p>
              )}
            </div>
            <footer className="flex items-center justify-between border-t border-(--border) px-5 py-3">
              <span className="text-xs text-(--text-secondary)">
                {selectedContextSourceIds.length
                  ? `${selectedContextSourceIds.length} tài liệu đã chọn`
                  : "Đang dùng tất cả tài liệu"}
              </span>
              <button type="button" onClick={() => setContextDialogOpen(false)} className="btn-primary">
                Xong
              </button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}
