"use client";

import {
  CSSProperties,
  FormEvent,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronDown,
  Copy,
  History,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from "lucide-react";
import { AnswerText, type Citation } from "@/components/answer-text";
import { Suggestions } from "@/components/ask-form";
import { DocTitle } from "@/components/doc-title";
import { Modal } from "@/components/modal";
import { SourceList } from "@/components/source-list";
import { ResizeHandle, SourcePanel, useResizableWidth, type SourceRef } from "@/components/source-panel";
import { suggestQuestions } from "@/lib/library";
import { quotedPart } from "@/lib/quotes";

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

type ContextSource = { id: string; title: string; departmentId: string | null };

type StoredMessage = {
  id: string;
  role: string;
  content: string;
  citations?: Citation[] | null;
  feedback?: Feedback;
};

function citationRef(citation: Citation, answer: string): SourceRef {
  return {
    key: `#${citation.referenceNumber}`,
    label: `#${citation.referenceNumber}`,
    sourceId: citation.sourceId,
    chunkId: citation.chunkId,
    title: citation.title,
    quoted: quotedPart(answer, citation.referenceNumber ?? 0),
  };
}

/** How the passages were found, in plain words. */
const ROUTES: Record<string, string> = {
  vector: "Tìm theo nghĩa và từ khoá",
  hybrid: "Tìm theo nghĩa, từ khoá và quan hệ trong đồ thị",
  graph: "Tìm theo quan hệ trong đồ thị",
  global: "Tổng hợp từ báo cáo chủ đề của cả kho",
};

/** Heading of the history list that a conversation goes under. */
function periodOf(conversation: ConversationSummary) {
  if (conversation.isPinned) return "Đã ghim";
  const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOfDay(new Date()) - startOfDay(new Date(conversation.createdAt))) / 86_400_000);
  if (days <= 0) return "Hôm nay";
  if (days === 1) return "Hôm qua";
  return days < 7 ? "Trong tuần" : "Trước đó";
}

/** The citation currently shown in the source panel. */
type ActiveSource = {
  messageIndex: number;
  citation: Citation;
};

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
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-sm transition hover:bg-(--hover-bg) disabled:opacity-40 ${
        pressed ? "font-semibold text-(--accent)" : "text-(--text-secondary) hover:text-(--text)"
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
  /** On a phone the history covers the page. */
  const [historyOpen, setHistoryOpen] = useState(false);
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
    // Read once, when the page opens.
    url.searchParams.delete("q");
    url.searchParams.delete("source");
    const method = replace ? "replaceState" : "pushState";
    window.history[method](null, "", `${url.pathname}${url.search}${url.hash}`);
  }

  function closeSourcePanel() {
    setActive(undefined);
  }

  async function openConversation(id: string, updateUrl = true) {
    if (loading) return;
    setError("");
    setHistoryOpen(false);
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
    // ?conversation= opens one; ?q= (home page) asks at once; ?source= asks about one document.
    const params = new URLSearchParams(window.location.search);
    const initialConversationId = params.get("conversation");
    const asked = params.get("q")?.trim();
    const source = params.get("source");
    if (source) setSelectedContextSourceIds([source]);
    if (initialConversationId) void openConversation(initialConversationId, false);
    else if (asked || source) updateConversationUrl(undefined, true);
    if (asked && !initialConversationId) void submit(asked);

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

  async function submit(q: string) {
    if (!q || loading) return;
    setQuestion("");
    setItems((prev) => [...prev, { role: "user", content: q }]);
    await ask(q);
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submit(question.trim());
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
    setHistoryOpen(false);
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

  const activeAnswer = active ? items[active.messageIndex] : undefined;
  const sourceRefs = useMemo(
    () => (activeAnswer?.citations ?? []).map((citation) => citationRef(citation, activeAnswer!.content)),
    [activeAnswer],
  );

  const filteredConversations = conversations.filter((conversation) =>
    conversation.title.toLowerCase().includes(historyFilter.trim().toLowerCase()),
  );

  const departmentOf = (sourceId: string) => contextSources.find((source) => source.id === sourceId)?.departmentId;
  const suggestions = useMemo(() => suggestQuestions(contextSources.map((source) => source.title)), [contextSources]);
  const onlySource = contextSources.find((source) => source.id === selectedContextSourceIds[0]);

  /* ---------------- render ---------------- */

  return (
    <div className="flex h-full min-h-0">
      {/* Earlier questions */}
      <aside
        style={{ "--history": `${showHistory ? historyPanel.width : 56}px` } as CSSProperties}
        className={`shrink-0 flex-col border-r border-(--border) bg-(--bg) md:relative md:flex md:w-(--history) ${
          historyOpen ? "fixed inset-0 z-40 flex" : "hidden"
        }`}
      >
        <div className="flex items-center gap-1 p-3">
          {showHistory ? (
            <button type="button" onClick={startNewChat} disabled={loading} className="btn-ghost flex-1">
              <Plus size={17} /> Câu hỏi mới
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setShowHistory((value) => !value)}
            className="hidden rounded-md p-1.5 text-(--text-secondary) hover:bg-(--hover-bg) md:block"
            title={showHistory ? "Thu gọn" : "Mở danh sách câu đã hỏi"}
          >
            {showHistory ? <PanelLeftClose size={19} /> : <PanelLeftOpen size={19} />}
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen(false)}
            className="rounded-md p-2 text-(--text-secondary) md:hidden"
            aria-label="Đóng"
          >
            <X size={20} />
          </button>
        </div>

        {showHistory ? (
          <>
            <div className="relative px-3 pb-2">
              <Search
                size={15}
                className="pointer-events-none absolute left-5.5 top-2.5 text-(--text-tertiary)"
              />
              <input
                type="search"
                value={historyFilter}
                onChange={(event) => setHistoryFilter(event.target.value)}
                placeholder="Tìm câu đã hỏi"
                aria-label="Tìm câu đã hỏi"
                className="field min-h-9 py-1 pl-8 text-sm"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
              {historyLoading && !conversations.length ? (
                <div className="flex justify-center py-8">
                  <LoaderCircle className="animate-spin text-(--text-tertiary)" size={22} />
                </div>
              ) : filteredConversations.length === 0 ? (
                <p className="py-6 text-sm text-(--text-secondary)">
                  {conversations.length ? "Không có câu hỏi nào khớp." : "Câu bạn hỏi sẽ được giữ lại ở đây."}
                </p>
              ) : (
                <ul>
                  {filteredConversations.map((conversation, i) => {
                    const isEditing = editingConversationId === conversation.id;
                    const isActive = conversationId === conversation.id;
                    const period = periodOf(conversation);
                    const previous = filteredConversations[i - 1];
                    return (
                      <li key={conversation.id}>
                        {!previous || periodOf(previous) !== period ? (
                          <h2 className="border-b border-(--text) pb-1 pt-4 text-xs font-semibold text-(--text-secondary)">
                            {period}
                          </h2>
                        ) : null}
                        <div className={`group relative border-b border-(--border) ${isActive ? "bg-(--accent-light)" : "hover:bg-(--hover-bg)"}`}>
                          {isEditing ? (
                            <form
                              className="flex items-center gap-1 py-1.5"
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
                                aria-label="Tên mới"
                                value={titleDraft}
                                onChange={(event) => setTitleDraft(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key === "Escape") setEditingConversationId(undefined);
                                }}
                                className="field min-h-9 min-w-0 flex-1 px-2 py-1 text-sm"
                              />
                              <button type="submit" title="Lưu tên" className="rounded p-1.5 hover:bg-(--hover-bg)">
                                <Check size={16} />
                              </button>
                              <button
                                type="button"
                                title="Bỏ"
                                onClick={() => setEditingConversationId(undefined)}
                                className="rounded p-1.5 hover:bg-(--hover-bg)"
                              >
                                <X size={16} />
                              </button>
                            </form>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => void openConversation(conversation.id)}
                                aria-current={isActive ? "true" : undefined}
                                className="block w-full px-2 py-2 text-left text-sm"
                              >
                                <span className={`line-clamp-2 ${isActive ? "font-semibold" : ""}`}>{conversation.title}</span>
                              </button>
                              <div className="absolute right-1 top-1 flex rounded-md bg-(--surface-elevated) reveal shadow-sm">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTitleDraft(conversation.title);
                                    setEditingConversationId(conversation.id);
                                  }}
                                  className="rounded p-1.5 text-(--text-secondary) hover:text-(--accent)"
                                  title="Đổi tên"
                                >
                                  <Pencil size={14} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void deleteConversation(conversation)}
                                  className="rounded p-1.5 text-(--text-secondary) hover:text-(--danger)"
                                  title="Xóa"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </div>
                            </>
                          )}
                        </div>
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
          <button
            type="button"
            onClick={startNewChat}
            disabled={loading}
            className="mx-auto rounded-md p-2 text-(--text-secondary) hover:bg-(--hover-bg)"
            title="Câu hỏi mới"
          >
            <Plus size={19} />
          </button>
        )}
      </aside>

      {/* Questions and answers */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-(--border) px-4 py-1.5 md:hidden">
          <button type="button" onClick={() => setHistoryOpen(true)} className="flex min-h-10 items-center gap-2 text-sm">
            <History size={18} /> Câu đã hỏi
          </button>
          <button type="button" onClick={startNewChat} disabled={loading} className="flex min-h-10 items-center gap-1.5 text-sm">
            <Plus size={18} /> Câu hỏi mới
          </button>
        </div>

        <div ref={conversationRef} className="min-h-0 flex-1 overflow-y-auto">
          {items.length === 0 ? (
            <div className="mx-auto flex min-h-full max-w-3xl flex-col justify-end px-4 pb-8 pt-6 sm:px-8">
              <h1 className="display-title text-[28px] sm:text-4xl">Hỏi về quy định, quy trình của công ty</h1>
              <p className="mt-3 max-w-[58ch] text-(--text-secondary)">
                Câu trả lời được soạn từ {contextSources.length} văn bản bạn được xem. Mỗi ý có số căn cứ; bấm vào số để đọc
                đúng điều khoản gốc.
              </p>
              {suggestions.length ? (
                <>
                  <h2 className="mt-8 text-sm font-semibold">Thử hỏi</h2>
                  <Suggestions questions={suggestions} onPick={(q) => void submit(q)} />
                </>
              ) : null}
            </div>
          ) : (
            <div className="mx-auto max-w-3xl px-4 pb-10 pt-2 sm:px-8">
              {items.map((item, index) =>
                item.role === "user" ? (
                  <div key={index} className="group flex items-start gap-3 border-b-2 border-(--text) pb-2.5 pt-8">
                    <h2 className="min-w-0 flex-1 whitespace-pre-wrap wrap-break-word text-xl font-semibold leading-snug">
                      {item.content}
                    </h2>
                    <div className="flex shrink-0 reveal">
                      <ActionButton
                        label={copiedKey === `u${index}` ? "Đã sao chép" : "Sao chép câu hỏi"}
                        onClick={() => void copyText(`u${index}`, item.content)}
                      >
                        {copiedKey === `u${index}` ? <Check size={16} /> : <Copy size={16} />}
                      </ActionButton>
                      <ActionButton label="Sửa và hỏi lại" disabled={loading} onClick={() => editQuestion(item.content)}>
                        <Pencil size={16} />
                      </ActionButton>
                    </div>
                  </div>
                ) : (
                  <article key={index} className="space-y-5 pt-5">
                    <AnswerText
                      content={item.content}
                      citations={item.citations ?? []}
                      activeRef={active?.messageIndex === index ? active.citation.referenceNumber : undefined}
                      onCite={(citation) => openCitation(index, citation)}
                    />

                    {item.streaming && !item.content ? (
                      <p role="status" className="flex items-center gap-2.5 text-(--text-secondary)">
                        <LoaderCircle className="animate-spin text-(--accent)" size={18} />
                        Đang tìm trong {selectedContextSourceIds.length || contextSources.length} văn bản…
                      </p>
                    ) : null}

                    {!item.streaming && item.citations?.length ? (
                      <SourceList
                        citations={item.citations}
                        activeRef={active?.messageIndex === index ? active.citation.referenceNumber : undefined}
                        departmentOf={departmentOf}
                        onCite={(citation) => openCitation(index, citation)}
                      />
                    ) : null}

                    {!item.streaming ? (
                      <div className="-ml-2 flex flex-wrap items-center gap-x-1">
                        <ActionButton label="Sao chép câu trả lời" onClick={() => void copyText(`a${index}`, item.content)}>
                          {copiedKey === `a${index}` ? <Check size={16} /> : <Copy size={16} />}
                          {copiedKey === `a${index}` ? "Đã chép" : "Chép"}
                        </ActionButton>
                        {index === items.length - 1 ? (
                          <ActionButton label="Trả lời lại câu này" disabled={loading} onClick={() => void retryLast()}>
                            <RotateCcw size={16} /> Trả lời lại
                          </ActionButton>
                        ) : null}
                        {item.id ? (
                          <>
                            <ActionButton
                              label="Câu trả lời đúng"
                              pressed={item.feedback === 1}
                              onClick={() => void sendFeedback(index, 1)}
                            >
                              <ThumbsUp size={16} /> Đúng
                            </ActionButton>
                            <ActionButton
                              label="Câu trả lời chưa đúng"
                              pressed={item.feedback === -1}
                              onClick={() => void sendFeedback(index, -1)}
                            >
                              <ThumbsDown size={16} /> Chưa đúng
                            </ActionButton>
                          </>
                        ) : null}
                        {item.route ? (
                          <span className="ml-auto pl-2 text-xs text-(--text-tertiary)">{ROUTES[item.route] ?? item.route}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                ),
              )}
              {!loading && items[items.length - 1].role === "user" ? (
                <div className="flex flex-wrap items-center gap-3 pt-5 text-(--text-secondary)">
                  Câu hỏi này chưa có câu trả lời.
                  <button type="button" onClick={() => void retryLast()} className="btn-ghost">
                    <RotateCcw size={16} /> Thử lại
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>

        <footer className="shrink-0 px-4 pb-3 sm:px-8">
          <div className="mx-auto max-w-[44rem]">
            {error ? (
              <p role="alert" className="mb-2 border-2 border-(--danger) bg-(--danger-light) px-3 py-2 text-sm">
                {error}
              </p>
            ) : null}
            <form onSubmit={onSubmit} className="ask-box">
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
                aria-label="Câu hỏi"
                placeholder={items.length ? "Hỏi tiếp…" : "Viết câu hỏi của bạn"}
                disabled={loading}
                className="block max-h-48 w-full resize-none bg-transparent px-4 pt-3 text-base outline-none disabled:opacity-50"
              />
              <div className="flex items-center justify-between gap-3 py-2 pl-2 pr-2">
                <button
                  type="button"
                  onClick={() => setContextDialogOpen(true)}
                  className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-(--text-secondary) hover:bg-(--hover-bg) hover:text-(--text)"
                >
                  <span className="truncate">
                    Tìm trong{" "}
                    {selectedContextSourceIds.length === 0
                      ? "tất cả văn bản"
                      : selectedContextSourceIds.length === 1 && onlySource
                        ? onlySource.title
                        : `${selectedContextSourceIds.length} văn bản đã chọn`}
                  </span>
                  <ChevronDown size={15} className="shrink-0" />
                </button>
                {loading ? (
                  <button type="button" onClick={stopAnswer} className="btn-ghost shrink-0">
                    <Square size={13} fill="currentColor" /> Dừng
                  </button>
                ) : (
                  <button type="submit" disabled={!question.trim()} className="btn-primary shrink-0 px-6">
                    Hỏi
                  </button>
                )}
              </div>
            </form>
            <p className="mt-1.5 text-xs text-(--text-tertiary)">
              Câu trả lời do AI soạn từ văn bản. Hãy mở căn cứ để đối chiếu trước khi dùng.
            </p>
          </div>
        </footer>
      </section>

      {/* Source panel */}
      {active && (
        <SourcePanel
          refs={sourceRefs}
          active={
            sourceRefs.find((ref) => ref.key === `#${active.citation.referenceNumber}`) ??
            citationRef(active.citation, activeAnswer?.content ?? "")
          }
          departmentOf={departmentOf}
          onSelectRef={(ref) => {
            const citation = activeAnswer?.citations?.find((c) => `#${c.referenceNumber}` === ref.key);
            if (citation) openCitation(active.messageIndex, citation);
          }}
          onClose={closeSourcePanel}
        />
      )}

      {contextDialogOpen && (
        <Modal
          title="Tìm trong văn bản nào?"
          onClose={() => setContextDialogOpen(false)}
          footer={
            <>
              <span className="mr-auto text-sm text-(--text-secondary)">
                {selectedContextSourceIds.length ? `Đã chọn ${selectedContextSourceIds.length} văn bản` : "Đang tìm trong tất cả"}
              </span>
              <button type="button" onClick={() => setContextDialogOpen(false)} className="btn-primary">
                Xong
              </button>
            </>
          }
        >
          <label className="flex min-h-11 cursor-pointer items-center gap-3 border-b-2 border-(--text) font-semibold">
            <input
              type="checkbox"
              checked={selectedContextSourceIds.length === 0}
              onChange={() => setSelectedContextSourceIds([])}
              className="h-4.5 w-4.5 accent-(--accent)"
            />
            Tất cả {contextSources.length} văn bản tôi được xem
          </label>
          {contextSources.length ? (
            contextSources.map((source) => (
              <label
                key={source.id}
                className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-(--border) py-2 hover:bg-(--hover-bg)"
              >
                <input
                  type="checkbox"
                  checked={selectedContextSourceIds.includes(source.id)}
                  onChange={(event) =>
                    setSelectedContextSourceIds((current) =>
                      event.target.checked ? [...current, source.id] : current.filter((id) => id !== source.id),
                    )
                  }
                  className="h-4.5 w-4.5 shrink-0 accent-(--accent)"
                />
                <DocTitle title={source.title} departmentId={source.departmentId} />
              </label>
            ))
          ) : (
            <p className="py-6 text-(--text-secondary)">Chưa có văn bản nào đã xử lý xong mà bạn được xem.</p>
          )}
        </Modal>
      )}
    </div>
  );
}
