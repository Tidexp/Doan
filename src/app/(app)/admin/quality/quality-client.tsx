"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Flag, Network, RotateCcw, Search, Trash2, X } from "lucide-react";
import { DocTitle } from "@/components/doc-title";
import { useFileColour } from "@/components/file-colours";
import { ForceGraph, type ForceEdge, type ForceNode, type NodeKind } from "@/components/force-graph";
import { Passage } from "@/components/passage";
import { SourcePanel, type SourceRef } from "@/components/source-panel";
import { useLibrary } from "@/components/use-library";
import { Versus } from "@/components/versus";
import { splitTitle } from "@/lib/library";
import { blocksOf, markBlocks, ownSentences } from "@/lib/quotes";
import { fold } from "@/lib/utils";

type Status = "open" | "resolved" | "dismissed";
type Review = {
  status: "resolved" | "dismissed";
  correctSourceId: string | null;
  note: string | null;
  reviewerName: string | null;
  reviewedAt: string;
};
type Report = { id: string; reporterName: string | null; message: string | null; createdAt: string };
type Conflict = {
  id: string;
  key: string;
  leftSourceId: string;
  leftTitle: string;
  rightSourceId: string;
  rightTitle: string;
  leftChunkId: string | null;
  rightChunkId: string | null;
  subject: string | null;
  attribute: string | null;
  leftText: string;
  rightText: string;
  reason: string | null;
  status: Status;
  review: Review | null;
  reports: Report[];
};
type Duplicate = {
  key: string;
  leftSourceId: string;
  leftTitle: string;
  rightSourceId: string;
  rightTitle: string;
  similarity: number;
  chunkPairs: number;
  status: Status;
  review: Review | null;
  reports: Report[];
};
type GraphDoc = {
  id: string;
  title: string;
  departmentId: string | null;
  departmentName: string | null;
  conflicts: number;
  duplicates: number;
};
type Payload = {
  role: string;
  counts: { conflicts: Record<Status, number>; duplicates: Record<Status, number>; reported: number };
  conflicts: Conflict[];
  duplicates: Duplicate[];
  graph: { nodes: GraphDoc[] };
};
type ChunkPair = {
  similarity: number;
  left: { chunkId: string; content: string };
  right: { chunkId: string; content: string };
};
type TopicFact = { sourceId: string; chunkId: string; title: string; value: string };
type Panel = { refs: SourceRef[]; active: SourceRef; mark: string };

const STATUS_TABS: Array<{ value: Status | "all"; label: string }> = [
  { value: "open", label: "Chờ xử lý" },
  { value: "resolved", label: "Đã xử lý" },
  { value: "dismissed", label: "Đã bỏ qua" },
  { value: "all", label: "Tất cả" },
];

/** Findings shown at once; the rest on demand. */
const PAGE = 20;
const topicId = (c: Conflict) => `topic:${fold(`${c.subject ?? ""}|${c.attribute ?? ""}`)}`;
/** What a contradiction is about: "Quà sinh nhật: giá trị". */
const topicOf = (c: Conflict) =>
  c.subject && c.attribute
    ? `${c.subject.charAt(0).toLocaleUpperCase("vi")}${c.subject.slice(1)}: ${c.attribute}`
    : "Hai chỗ trong cùng một văn bản";
const when = (date: string) => new Date(date).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });
const inTwoLines = (title: string) => {
  const { name, unit } = splitTitle(title);
  return unit ? `${name}\n${unit}` : name;
};

function ReviewLine({ review }: { review: Review }) {
  return (
    <p className="text-sm text-(--text-secondary)">
      {review.status === "dismissed" ? "Đã bỏ qua: không phải vấn đề" : "Đã xử lý"}
      {review.reviewerName ? `, ${review.reviewerName}` : ""}, {when(review.reviewedAt)}
      {review.note ? `. Ghi chú: ${review.note}` : ""}
    </p>
  );
}

function Reports({ reports }: { reports: Report[] }) {
  if (!reports.length) return null;
  return (
    <div className="border-l-4 border-(--warning) bg-(--warning-light) px-3 py-2 text-sm">
      <p className="font-semibold">{reports.length} nhân viên báo cảnh báo này sai</p>
      <ul>
        {reports.map((r) => (
          <li key={r.id}>
            {r.reporterName ?? "Ẩn danh"}
            {r.message ? `: “${r.message}”` : " (không ghi lý do)"}, {when(r.createdAt)}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function QualityClient({ role, initialQuery = "" }: { role: string; initialQuery?: string }) {
  const [status, setStatus] = useState<Status | "all">(initialQuery ? "all" : "open");
  const [kind, setKind] = useState<"all" | "conflict" | "duplicate">("all");
  const [onlyReported, setOnlyReported] = useState(false);
  // A link from a document asks for one finding, by its key.
  const [onlyKey, setOnlyKey] = useState(initialQuery.includes("|") ? initialQuery : "");
  const [query, setQuery] = useState(onlyKey ? "" : initialQuery);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [showGraph, setShowGraph] = useState(false);
  const [limits, setLimits] = useState({ conflicts: PAGE, duplicates: PAGE });
  const [detail, setDetail] = useState<Record<string, "graph" | "compare" | undefined>>({});
  const [topics, setTopics] = useState<Record<string, TopicFact[] | string>>({});
  const [pairs, setPairs] = useState<Record<string, ChunkPair[] | string>>({});
  const [panel, setPanel] = useState<Panel | null>(null);
  const { departmentOf } = useLibrary();
  const fileColour = useFileColour();

  const load = useCallback(async () => {
    setError("");
    try {
      const response = await fetch(`/api/quality?status=${status}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không tải được dữ liệu.");
      setData(json as Payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không tải được dữ liệu.");
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  /* ---------------- actions ---------------- */

  async function review(kindName: "conflict" | "duplicate", key: string, action: "resolve" | "dismiss" | "reopen", correctSourceId?: string) {
    setBusyKey(key);
    setError("");
    try {
      const response = await fetch("/api/quality/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: kindName, key, action, correctSourceId, note: notes[key] || undefined }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? "Không lưu được.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không lưu được.");
    } finally {
      setBusyKey(null);
    }
  }

  async function deleteDocument(id: string, title: string, key: string) {
    if (!window.confirm(`Xóa vĩnh viễn văn bản "${title}"? Thao tác này không hoàn tác được.`)) return;
    setBusyKey(key);
    try {
      const response = await fetch(`/api/documents/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        throw new Error(json.error ?? "Không xóa được văn bản.");
      }
      if (panel?.active.sourceId === id) setPanel(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không xóa được văn bản.");
    } finally {
      setBusyKey(null);
    }
  }

  async function loadTopic(c: Conflict) {
    if (topics[c.key] || !c.subject || !c.attribute) return;
    const params = new URLSearchParams({ subject: c.subject, attribute: c.attribute });
    const response = await fetch(`/api/quality/topic?${params}`);
    const json = await response.json();
    setTopics((t) => ({ ...t, [c.key]: response.ok ? json.facts : json.error ?? "Không tải được đồ thị." }));
  }

  async function loadPairs(d: Duplicate): Promise<ChunkPair[]> {
    const cached = pairs[d.key];
    if (Array.isArray(cached)) return cached;
    const response = await fetch(`/api/quality/duplicate?left=${d.leftSourceId}&right=${d.rightSourceId}`);
    const json = await response.json();
    setPairs((p) => ({ ...p, [d.key]: response.ok ? json.pairs : json.error ?? "Không tải được nội dung." }));
    return response.ok ? json.pairs : [];
  }

  function toggleDetail(key: string, mode: "graph" | "compare") {
    setDetail((d) => ({ ...d, [key]: d[key] === mode ? undefined : mode }));
  }

  /* ---------------- source panel ---------------- */

  function openConflictSide(c: Conflict, side: "left" | "right") {
    const refs: SourceRef[] = [
      { key: `${c.key}|A`, label: "", sourceId: c.leftSourceId, chunkId: c.leftChunkId, title: c.leftTitle, quoted: c.leftText },
      { key: `${c.key}|B`, label: "", sourceId: c.rightSourceId, chunkId: c.rightChunkId, title: c.rightTitle, quoted: c.rightText },
    ];
    setPanel({ refs, active: side === "left" ? refs[0] : refs[1], mark: `Chỗ ghi “${side === "left" ? c.leftText : c.rightText}”` });
  }

  function openDuplicate(d: Duplicate, side: "left" | "right") {
    const refs: SourceRef[] = [
      { key: `${d.key}|A`, label: "", sourceId: d.leftSourceId, chunkId: null, title: d.leftTitle },
      { key: `${d.key}|B`, label: "", sourceId: d.rightSourceId, chunkId: null, title: d.rightTitle },
    ];
    setPanel({ refs, active: side === "left" ? refs[0] : refs[1], mark: "" });
  }

  /** Every place a document is involved in a finding, as tabs; opens on the first. */
  function openDocument(docId: string, title: string) {
    const refs: SourceRef[] = [];
    for (const c of data?.conflicts ?? []) {
      const side =
        c.leftSourceId === docId
          ? { chunkId: c.leftChunkId, quoted: c.leftText }
          : c.rightSourceId === docId
            ? { chunkId: c.rightChunkId, quoted: c.rightText }
            : null;
      if (!side?.chunkId) continue;
      const same = refs.find((ref) => ref.chunkId === side.chunkId);
      if (same) same.quoted += `\n${side.quoted}`;
      else refs.push({ key: c.key, label: `${refs.length + 1}`, sourceId: docId, title, ...side });
    }
    const active = refs[0] ?? { key: `doc|${docId}`, label: "", sourceId: docId, chunkId: null, title };
    setPanel({ refs: refs.length ? refs : [active], active, mark: refs.length ? "Chỗ ghi khác văn bản khác" : "" });
  }

  /* ---------------- filtering ---------------- */

  const matchesQuery = useCallback(
    (key: string, text: string) => {
      if (onlyKey) return key === onlyKey;
      return fold(text).includes(fold(query.trim()));
    },
    [query, onlyKey],
  );
  const touches = (item: { leftSourceId: string; rightSourceId: string }) =>
    !selectedNode ||
    item.leftSourceId === selectedNode ||
    item.rightSourceId === selectedNode;

  const conflicts = (data?.conflicts ?? []).filter(
    (c) =>
      kind !== "duplicate" &&
      (!onlyReported || c.reports.length > 0) &&
      (!selectedNode?.startsWith("topic:") ? touches(c) : topicId(c) === selectedNode) &&
      matchesQuery(c.key, `${c.leftTitle} ${c.rightTitle} ${c.subject ?? ""} ${c.attribute ?? ""} ${c.leftText} ${c.rightText}`),
  );
  const duplicates = (data?.duplicates ?? []).filter(
    (d) =>
      kind !== "conflict" &&
      (!onlyReported || d.reports.length > 0) &&
      !selectedNode?.startsWith("topic:") &&
      touches(d) &&
      matchesQuery(d.key, `${d.leftTitle} ${d.rightTitle}`),
  );
  const count = (s: Status | "all") => {
    if (!data) return 0;
    const c = data.counts.conflicts;
    const d = data.counts.duplicates;
    return s === "all"
      ? Object.values(c).reduce((a, b) => a + b, 0) + Object.values(d).reduce((a, b) => a + b, 0)
      : c[s] + d[s];
  };

  /* ---------------- overall graph (knowledge-graph style) ---------------- */

  const graph = useMemo(() => {
    const nodes = new Map<string, ForceNode>();
    const edges: ForceEdge[] = [];
    const docs = new Map((data?.graph.nodes ?? []).map((d) => [d.id, d]));
    const kinds: Record<string, NodeKind> = { topic: { label: "Chỗ ghi khác nhau", color: "var(--danger)" } };
    const addDoc = (id: string, title: string, alert: boolean) => {
      const { departmentId, departmentName } = docs.get(id) ?? { departmentId: null, departmentName: null };
      const kind = departmentId ?? "none";
      kinds[kind] = { label: departmentName ?? "Chưa phân loại", color: fileColour(departmentId), shape: "file" };
      const existing = nodes.get(id);
      nodes.set(id, {
        id,
        label: inTwoLines(title),
        kind,
        weight: (existing?.weight ?? 0) + 1,
        title,
        alert: alert || existing?.alert,
      });
    };
    for (const c of conflicts) {
      const open = c.status === "open";
      addDoc(c.leftSourceId, c.leftTitle, open);
      addDoc(c.rightSourceId, c.rightTitle, open);
      const topic = topicId(c);
      nodes.set(topic, { id: topic, label: topicOf(c), kind: "topic", weight: (nodes.get(topic)?.weight ?? 0) + 1, title: topicOf(c) });
      const tone = (sideId: string): ForceEdge["tone"] =>
        open ? "danger" : c.review?.correctSourceId === sideId ? "success" : "muted";
      edges.push(
        { id: `${c.key}|L`, source: c.leftSourceId, target: topic, label: c.leftText, tone: tone(c.leftSourceId), title: `${c.leftTitle}: ${c.leftText}` },
        { id: `${c.key}|R`, source: c.rightSourceId, target: topic, label: c.rightText, tone: tone(c.rightSourceId), title: `${c.rightTitle}: ${c.rightText}` },
      );
    }
    for (const d of duplicates) {
      addDoc(d.leftSourceId, d.leftTitle, false);
      addDoc(d.rightSourceId, d.rightTitle, false);
      edges.push({
        id: d.key,
        source: d.leftSourceId,
        target: d.rightSourceId,
        label: `giống ${(d.similarity * 100).toFixed(0)}%`,
        tone: d.status === "open" ? "warning" : "muted",
        dashed: true,
        weight: 1 + Math.min(1.5, d.chunkPairs / 6),
        title: `${d.chunkPairs} mục giống nhau`,
      });
    }
    return { nodes: [...nodes.values()], edges, kinds };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, kind, onlyReported, query, onlyKey]);

  function onGraphNode(node: ForceNode) {
    setSelectedNode((current) => (current === node.id ? null : node.id));
    if (node.kind !== "topic") openDocument(node.id, node.title ?? node.label);
  }

  function onGraphEdge(edge: ForceEdge) {
    const c = data?.conflicts.find((x) => x.key === edge.id.replace(/\|[LR]$/, ""));
    const d = data?.duplicates.find((x) => x.key === edge.id);
    if (c) openConflictSide(c, edge.id.endsWith("|L") ? "left" : "right");
    else if (d) openDuplicate(d, "left");
  }

  /* ---------------- render ---------------- */

  const document = (id: string, title: string) => <DocTitle title={title} departmentId={departmentOf(id)} />;
  const note = (key: string) => (
    <input
      value={notes[key] ?? ""}
      onChange={(e) => setNotes((n) => ({ ...n, [key]: e.target.value }))}
      placeholder="Ghi chú (không bắt buộc)"
      aria-label="Ghi chú khi xử lý"
      className="field min-w-48 flex-1 text-sm sm:max-w-72"
    />
  );
  const more = (list: "conflicts" | "duplicates", total: number) =>
    total > limits[list] ? (
      <button type="button" onClick={() => setLimits((l) => ({ ...l, [list]: l[list] + PAGE }))} className="btn-ghost mt-5">
        Xem thêm {Math.min(PAGE, total - limits[list])} mục
      </button>
    ) : null;
  const heading = (title: ReactNode, total: number) => (
    <h2 className="border-b border-(--text) pb-2 text-lg font-semibold">
      {title} <span className="text-sm font-normal tabular-nums text-(--text-secondary)">{total}</span>
    </h2>
  );

  /** What one document says, with the button that declares it right. */
  const side = (c: Conflict, which: "left" | "right") => {
    const [id, title, text] = which === "left" ? [c.leftSourceId, c.leftTitle, c.leftText] : [c.rightSourceId, c.rightTitle, c.rightText];
    const right = c.review?.correctSourceId === id;
    return (
      <div className={`panel flex flex-col items-start gap-2.5 p-4 ${right ? "outline-2 outline-(--success)" : ""}`}>
        {document(id, title)}
        <button type="button" onClick={() => openConflictSide(c, which)} title="Mở chỗ ghi điều này" className="quote text-left">
          {text}
        </button>
        {c.status === "open" && c.leftSourceId !== c.rightSourceId ? (
          <button type="button" disabled={busyKey === c.key} onClick={() => review("conflict", c.key, "resolve", id)} className="btn-ghost mt-auto">
            Bản này đúng
          </button>
        ) : right ? (
          <p className="mt-auto flex items-center gap-1.5 font-semibold text-(--success)">
            <Check size={17} /> Bản đúng
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="page-pad">
          <header className="max-w-[72ch]">
            <h1 className="display-title text-[28px] sm:text-4xl">Đối chiếu văn bản</h1>
            <p className="mt-2 text-(--text-secondary)">
              Những chỗ hai văn bản ghi khác nhau, và những văn bản gần trùng nhau. Khi bạn chọn bản đúng, câu trả lời sẽ dùng
              theo bản đó.
              {role === "manager" ? " Bạn thấy những mục mà cả hai văn bản đều thuộc phạm vi của bạn." : ""}
            </p>
          </header>

          <div className="mt-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b-2 border-(--text)">
            <div role="tablist" aria-label="Tình trạng" className="flex gap-6 overflow-x-auto">
              {STATUS_TABS.map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={status === tab.value}
                  onClick={() => setStatus(tab.value)}
                  className="tab whitespace-nowrap"
                >
                  {tab.label} <span className="font-normal tabular-nums">{count(tab.value)}</span>
                </button>
              ))}
            </div>
            <label className="relative w-full pb-2 sm:w-72">
              <Search size={16} className="pointer-events-none absolute left-3 top-3 text-(--text-tertiary)" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setOnlyKey("");
                }}
                placeholder="Tìm văn bản, nội dung, giá trị"
                aria-label="Tìm trong danh sách"
                className="field pl-9 text-sm"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 py-4">
            {(
              [
                ["all", "Tất cả"],
                ["conflict", "Ghi khác nhau"],
                ["duplicate", "Gần trùng nhau"],
              ] as const
            ).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)} className="unit-tag min-h-9">
                {label}
              </button>
            ))}
            <button type="button" onClick={() => setOnlyReported((v) => !v)} aria-pressed={onlyReported} className="unit-tag min-h-9">
              <Flag size={14} /> Nhân viên báo sai <b>{data?.counts.reported ?? 0}</b>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowGraph(!showGraph);
                setSelectedNode(null);
              }}
              aria-pressed={showGraph}
              className="unit-tag min-h-9 sm:ml-auto"
            >
              <Network size={15} /> Xem trên đồ thị
            </button>
          </div>

          {onlyKey ? (
            <p className="mb-4 border-l-4 border-(--accent) bg-(--accent-light) px-4 py-2.5">
              Đang xem một mục bạn mở từ văn bản.{" "}
              <button type="button" onClick={() => setOnlyKey("")} className="font-semibold text-(--accent) hover:underline">
                Xem tất cả
              </button>
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mb-4 border-2 border-(--danger) bg-(--danger-light) px-4 py-3">
              {error}
            </p>
          ) : null}

          {showGraph ? (
            <section aria-label="Đồ thị các chỗ khác nhau" className="mb-8">
              <p className="mb-3 max-w-[80ch] text-sm text-(--text-secondary)">
                Hai văn bản cùng nối vào một điểm đỏ là ghi khác nhau ở chỗ đó. Nét đứt nối hai văn bản gần trùng. Bấm vào một
                điểm để lọc danh sách bên dưới.
              </p>
              {data ? (
                <ForceGraph
                  nodes={graph.nodes}
                  edges={graph.edges}
                  kinds={graph.kinds}
                  height={560}
                  selectedNodeId={selectedNode}
                  onNodeClick={onGraphNode}
                  onEdgeClick={onGraphEdge}
                  onBackgroundClick={() => setSelectedNode(null)}
                  emptyText="Không có mục nào khớp."
                />
              ) : (
                <div className="skeleton h-[560px]" />
              )}
              {selectedNode ? (
                <button type="button" onClick={() => setSelectedNode(null)} className="unit-tag mt-3 min-h-9">
                  Đang lọc: {graph.nodes.find((n) => n.id === selectedNode)?.title} <X size={15} />
                </button>
              ) : null}
            </section>
          ) : null}

          {!data && !error ? (
            <div aria-busy="true" className="space-y-6 pt-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton h-40" />
              ))}
            </div>
          ) : null}
          {data && !conflicts.length && !duplicates.length ? (
            <p className="py-10 text-(--text-secondary)">
              {status === "open" && !query && !onlyReported && !onlyKey && !selectedNode ? "Không còn mục nào chờ xử lý." : "Không có mục nào khớp."}
            </p>
          ) : null}

          {conflicts.length ? (
            <section aria-label="Ghi khác nhau">
              {heading("Ghi khác nhau", conflicts.length)}
              <ul>
                {conflicts.slice(0, limits.conflicts).map((c) => {
                  const busy = busyKey === c.key;
                  const topic = topics[c.key];
                  return (
                    <li key={c.key} className="space-y-3 border-b border-(--border) py-5">
                      <h3 className="font-semibold">{topicOf(c)}</h3>
                      <Versus sign="≠" left={side(c, "left")} right={side(c, "right")} />
                      {c.reason ? <p className="max-w-[90ch] text-sm text-(--text-secondary)">{c.reason}</p> : null}
                      <Reports reports={c.reports} />
                      {c.review ? <ReviewLine review={c.review} /> : null}
                      <div className="flex flex-wrap items-center gap-2">
                        {c.status === "open" ? (
                          <>
                            <button type="button" disabled={busy} onClick={() => review("conflict", c.key, "dismiss")} className="btn-ghost">
                              Không phải mâu thuẫn
                            </button>
                            <button type="button" disabled={busy} onClick={() => review("conflict", c.key, "resolve")} className="btn-ghost">
                              Đã sửa văn bản
                            </button>
                            {note(c.key)}
                          </>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => review("conflict", c.key, "reopen")} className="btn-ghost">
                            <RotateCcw size={15} /> Mở lại
                          </button>
                        )}
                        {c.subject && c.attribute ? (
                          <button
                            type="button"
                            onClick={() => {
                              toggleDetail(c.key, "graph");
                              void loadTopic(c);
                            }}
                            aria-expanded={detail[c.key] === "graph"}
                            className="text-sm text-(--accent) hover:underline sm:ml-auto"
                          >
                            {detail[c.key] === "graph" ? "Ẩn đồ thị" : "Các văn bản khác ghi thế nào?"}
                          </button>
                        ) : null}
                      </div>
                      {detail[c.key] === "graph" ? (
                        typeof topic === "string" ? (
                          <p className="text-(--danger)">{topic}</p>
                        ) : topic ? (
                          <TopicGraph
                            conflict={c}
                            facts={topic}
                            departmentOf={departmentOf}
                            onOpen={(fact) => {
                              const refs: SourceRef[] = topic
                                .filter((f, i) => topic.findIndex((x) => x.sourceId === f.sourceId) === i)
                                .map((f) => ({ key: `${c.key}|${f.sourceId}`, label: "", sourceId: f.sourceId, chunkId: f.chunkId, title: f.title, quoted: f.value }));
                              setPanel({ refs, active: refs.find((r) => r.sourceId === fact.sourceId) ?? refs[0], mark: "Chỗ ghi giá trị" });
                            }}
                          />
                        ) : (
                          <div className="skeleton h-72" />
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {more("conflicts", conflicts.length)}
            </section>
          ) : null}

          {duplicates.length ? (
            <section aria-label="Gần trùng nhau" className={conflicts.length ? "mt-12" : ""}>
              {heading("Gần trùng nhau", duplicates.length)}
              <ul>
                {duplicates.slice(0, limits.duplicates).map((d) => {
                  const busy = busyKey === d.key;
                  const list = pairs[d.key];
                  const sides = [
                    { id: d.leftSourceId, title: d.leftTitle, which: "left" as const },
                    { id: d.rightSourceId, title: d.rightTitle, which: "right" as const },
                  ];
                  const [left, right] = sides.map(({ id, title, which }) => (
                    <div key={which} className="panel flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                      <button type="button" onClick={() => openDuplicate(d, which)} title="Mở văn bản" className="text-left hover:text-(--accent)">
                        {document(id, title)}
                      </button>
                      {d.status === "open" ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => deleteDocument(id, title, d.key)}
                          className="inline-flex items-center gap-1.5 text-sm text-(--danger) hover:underline disabled:opacity-50"
                        >
                          <Trash2 size={15} /> Xóa bản này
                        </button>
                      ) : null}
                    </div>
                  ));
                  return (
                    <li key={d.key} className="space-y-3 border-b border-(--border) py-5">
                      <Versus sign="≈" left={left} right={right} />
                      <Reports reports={d.reports} />
                      {d.review ? <ReviewLine review={d.review} /> : null}
                      <div className="flex flex-wrap items-center gap-2">
                        {d.status === "open" ? (
                          <>
                            <button type="button" disabled={busy} onClick={() => review("duplicate", d.key, "dismiss")} className="btn-ghost">
                              Giữ cả hai
                            </button>
                            <button type="button" disabled={busy} onClick={() => review("duplicate", d.key, "resolve")} className="btn-ghost">
                              Đã xử lý
                            </button>
                            {note(d.key)}
                          </>
                        ) : (
                          <button type="button" disabled={busy} onClick={() => review("duplicate", d.key, "reopen")} className="btn-ghost">
                            <RotateCcw size={15} /> Mở lại
                          </button>
                        )}
                        <span className="text-sm text-(--text-secondary) sm:ml-auto">
                          Giống {(d.similarity * 100).toFixed(0)}% ở {d.chunkPairs} mục.{" "}
                          <button
                            type="button"
                            onClick={() => {
                              toggleDetail(d.key, "compare");
                              void loadPairs(d);
                            }}
                            aria-expanded={detail[d.key] === "compare"}
                            className="text-(--accent) hover:underline"
                          >
                            {detail[d.key] === "compare" ? "Ẩn so sánh" : "Khác nhau chỗ nào?"}
                          </button>
                        </span>
                      </div>
                      {detail[d.key] === "compare" ? (
                        typeof list === "string" ? (
                          <p className="text-(--danger)">{list}</p>
                        ) : list ? (
                          <PairList pairs={list} />
                        ) : (
                          <div className="skeleton h-40" />
                        )
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {more("duplicates", duplicates.length)}
            </section>
          ) : null}

          {role !== "admin" ? (
            <p className="mt-8 text-sm text-(--text-secondary)">
              Chỉ quản trị viên xóa được văn bản do người khác tải lên.{" "}
              <Link href="/documents" className="text-(--accent) hover:underline">
                Về trang Tài liệu
              </Link>
            </p>
          ) : null}
        </div>
      </div>

      {panel ? (
        <SourcePanel
          refs={panel.refs}
          active={panel.active}
          departmentOf={departmentOf}
          onSelectRef={(ref) => setPanel((p) => (p ? { ...p, active: ref, mark: ref.quoted ? `Chỗ ghi “${ref.quoted.split("\n")[0]}”` : p.mark } : p))}
          onClose={() => setPanel(null)}
          markText={() => panel.mark}
          markedFilterLabel="Chỉ mục liên quan"
        />
      ) : null}
    </div>
  );
}

/** Passages of two near-identical documents next to each other; what only one of them says is highlighted. */
function PairList({ pairs }: { pairs: ChunkPair[] }) {
  return (
    <div className="space-y-3 bg-(--surface) p-3 sm:p-5">
      {pairs.map(({ left, right, similarity }, i) => (
        <div key={i} className="grid gap-3 md:grid-cols-2">
          {(
            [
              [left.content, right.content],
              [right.content, left.content],
            ] as const
          ).map(([content, other], j) => (
            <div key={j} className="sheet max-h-72 overflow-y-auto px-5 py-4 text-[15.5px] leading-relaxed">
              <Passage blocks={markBlocks(blocksOf(content), (text) => ownSentences(text, blocksOf(other).map((block) => block.text).join(" ")))} />
            </div>
          ))}
          <p className="text-sm text-(--text-secondary) md:col-span-2">
            Mục {i + 1}, giống {(similarity * 100).toFixed(1)}%. Phần tô vàng chỉ có ở một bản.
          </p>
        </div>
      ))}
    </div>
  );
}

/** One contradiction in the knowledge graph: the topic, and what each document says about it. */
function TopicGraph({
  conflict,
  facts,
  departmentOf,
  onOpen,
}: {
  conflict: Conflict;
  facts: TopicFact[];
  departmentOf: (sourceId: string) => string | null | undefined;
  onOpen: (fact: TopicFact) => void;
}) {
  const fileColour = useFileColour();
  const { nodes, edges, kinds } = useMemo(() => {
    const topic = topicOf(conflict);
    const nodes: ForceNode[] = [{ id: "topic", label: topic, kind: "topic", weight: 3, title: topic }];
    const edges: ForceEdge[] = [];
    const kinds: Record<string, NodeKind> = { topic: { label: "Nội dung", color: "var(--danger)" } };
    for (const f of facts) {
      if (nodes.some((node) => node.id === f.sourceId)) continue;
      const involved = f.sourceId === conflict.leftSourceId || f.sourceId === conflict.rightSourceId;
      const kind = involved ? "conflict" : "document";
      kinds[kind] ??= { label: involved ? "Hai bản đang đối chiếu" : "Văn bản khác", color: fileColour(departmentOf(f.sourceId)), shape: "file" };
      nodes.push({ id: f.sourceId, label: inTwoLines(f.title), kind, weight: involved ? 2 : 1, title: `${f.title}: ${f.value}` });
      edges.push({
        id: `fact|${f.sourceId}`,
        source: f.sourceId,
        target: "topic",
        label: f.value,
        tone: involved ? (conflict.review?.correctSourceId === f.sourceId ? "success" : "danger") : "default",
        title: `${f.title}: ${f.value}`,
      });
    }
    return { nodes, edges, kinds };
  }, [conflict, facts, departmentOf, fileColour]);
  if (!facts.length) return <p className="text-(--text-secondary)">Đồ thị chưa có số liệu nào về nội dung này.</p>;
  const open = (sourceId: string) => {
    const fact = facts.find((f) => f.sourceId === sourceId);
    if (fact) onOpen(fact);
  };
  return (
    <ForceGraph
      nodes={nodes}
      edges={edges}
      kinds={kinds}
      height={380}
      onNodeClick={(node) => open(node.id)}
      onEdgeClick={(edge) => open(edge.source)}
    />
  );
}
