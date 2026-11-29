"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Flag,
  GitCompare,
  Network,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { ForceGraph, NEO_COLORS, type ForceEdge, type ForceNode, type NodeKind } from "@/components/force-graph";
import { SourcePanel, type SourceRef } from "@/components/source-panel";
import { AdminTabs } from "../admin-tabs";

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

const STATUS_BADGE: Record<Status, { label: string; className: string }> = {
  open: { label: "Chờ xử lý", className: "bg-(--warning-light) text-(--warning)" },
  resolved: { label: "Đã xử lý", className: "bg-(--success-light) text-(--success)" },
  dismissed: { label: "Đã bỏ qua", className: "bg-(--hover-bg) text-(--muted)" },
};

const KINDS: Record<string, NodeKind> = {
  document: { label: "Tài liệu", color: NEO_COLORS.orange },
  topic: { label: "Chủ đề mâu thuẫn", color: NEO_COLORS.blue },
  department: { label: "Phòng ban", color: NEO_COLORS.beige, text: "#3b3226" },
};

const TOPIC_KINDS: Record<string, NodeKind> = {
  topic: { label: "Chủ đề", color: NEO_COLORS.blue },
  conflict: { label: "Tài liệu của mâu thuẫn", color: NEO_COLORS.red },
  document: { label: "Tài liệu khác", color: NEO_COLORS.orange },
};

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase();
const short = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const topicId = (c: Conflict) => `topic:${fold(`${c.subject ?? ""}|${c.attribute ?? ""}`)}`;

function ReviewLine({ review, conflict }: { review: Review; conflict?: Conflict }) {
  const correctTitle =
    conflict && review.correctSourceId
      ? review.correctSourceId === conflict.leftSourceId
        ? conflict.leftTitle
        : conflict.rightTitle
      : null;
  return (
    <p className="text-xs text-(--muted)">
      {review.status === "dismissed" ? "Đánh dấu không phải vấn đề" : "Đã xử lý"}
      {correctTitle ? <> · bản đúng: <span className="font-medium text-(--text)">{correctTitle}</span></> : null}
      {review.reviewerName ? ` · ${review.reviewerName}` : ""} ·{" "}
      {new Date(review.reviewedAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
      {review.note ? <> · “{review.note}”</> : null}
    </p>
  );
}

function Reports({ reports }: { reports: Report[] }) {
  if (!reports.length) return null;
  return (
    <div className="rounded-lg border border-(--warning)/40 bg-(--warning-light) px-3 py-2 text-xs">
      <p className="font-medium text-(--warning)">
        <Flag size={12} className="mr-1 inline" />
        {reports.length} nhân viên báo cáo cảnh báo này sai
      </p>
      <ul className="mt-1 space-y-0.5 text-(--text)">
        {reports.map((r) => (
          <li key={r.id}>
            <span className="font-medium">{r.reporterName ?? "Ẩn danh"}</span>
            {r.message ? `: “${r.message}”` : " (không ghi lý do)"}
            <span className="text-(--muted)">
              {" "}· {new Date(r.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SectionHeader({
  title,
  subtitle,
  open,
  onToggle,
  icon,
}: {
  title: string;
  subtitle?: string;
  open: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex w-full items-center gap-2 px-4 py-3.5 text-left sm:px-6"
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        {subtitle ? <span className="block text-xs text-(--muted)">{subtitle}</span> : null}
      </span>
      <ChevronDown size={18} className={`shrink-0 text-(--muted) transition-transform ${open ? "" : "-rotate-90"}`} />
    </button>
  );
}

export default function QualityClient({ role, initialQuery = "" }: { role: string; initialQuery?: string }) {
  const [status, setStatus] = useState<Status | "all">(initialQuery ? "all" : "open");
  const [kind, setKind] = useState<"all" | "conflict" | "duplicate">("all");
  const [onlyReported, setOnlyReported] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [sections, setSections] = useState({ graph: true, conflicts: true, duplicates: true });
  const [openItems, setOpenItems] = useState<Set<string>>(new Set());
  const [detail, setDetail] = useState<Record<string, "graph" | "compare" | undefined>>({});
  const [topics, setTopics] = useState<Record<string, TopicFact[] | string>>({});
  const [pairs, setPairs] = useState<Record<string, ChunkPair[] | string>>({});
  const [panel, setPanel] = useState<Panel | null>(null);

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
    if (!window.confirm(`Xoá vĩnh viễn tài liệu "${title}"? Thao tác này không hoàn tác được.`)) return;
    setBusyKey(key);
    try {
      const response = await fetch(`/api/documents/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        throw new Error(json.error ?? "Không xoá được tài liệu.");
      }
      if (panel?.active.sourceId === id) setPanel(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không xoá được tài liệu.");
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

  function toggleItem(key: string) {
    setOpenItems((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleDetail(key: string, mode: "graph" | "compare") {
    setDetail((d) => ({ ...d, [key]: d[key] === mode ? undefined : mode }));
  }

  /* ---------------- source panel ---------------- */

  function openConflictSide(c: Conflict, side: "left" | "right") {
    const refs: SourceRef[] = [
      { key: `${c.key}|A`, label: "Bên A", sourceId: c.leftSourceId, chunkId: c.leftChunkId, title: c.leftTitle },
      { key: `${c.key}|B`, label: "Bên B", sourceId: c.rightSourceId, chunkId: c.rightChunkId, title: c.rightTitle },
    ];
    setPanel({ refs, active: side === "left" ? refs[0] : refs[1], mark: "Đoạn có mâu thuẫn" });
  }

  async function openDuplicateSide(d: Duplicate, side: "left" | "right") {
    const list = await loadPairs(d);
    const refs: SourceRef[] = list.slice(0, 8).flatMap((p, i) => [
      { key: `${d.key}|A${i}`, label: `A${i + 1}`, sourceId: d.leftSourceId, chunkId: p.left.chunkId, title: d.leftTitle },
      { key: `${d.key}|B${i}`, label: `B${i + 1}`, sourceId: d.rightSourceId, chunkId: p.right.chunkId, title: d.rightTitle },
    ]);
    if (!refs.length) {
      const fallback = side === "left"
        ? { key: `${d.key}|A`, label: "A", sourceId: d.leftSourceId, chunkId: null, title: d.leftTitle }
        : { key: `${d.key}|B`, label: "B", sourceId: d.rightSourceId, chunkId: null, title: d.rightTitle };
      setPanel({ refs: [fallback], active: fallback, mark: "Đoạn trùng lặp" });
      return;
    }
    setPanel({ refs, active: refs[side === "left" ? 0 : 1], mark: "Đoạn trùng lặp" });
  }

  /** Every place a document is involved in a finding, as tabs; opens on the first. */
  function openDocument(docId: string, title: string) {
    const refs: SourceRef[] = [];
    let n = 0;
    for (const c of data?.conflicts ?? []) {
      if (c.leftSourceId === docId && c.leftChunkId) refs.push({ key: `${c.key}|L`, label: `#${++n}`, sourceId: docId, chunkId: c.leftChunkId, title });
      else if (c.rightSourceId === docId && c.rightChunkId) refs.push({ key: `${c.key}|R`, label: `#${++n}`, sourceId: docId, chunkId: c.rightChunkId, title });
    }
    const unique = refs.filter((r, i) => refs.findIndex((x) => x.chunkId === r.chunkId) === i);
    const active = unique[0] ?? { key: `doc|${docId}`, label: "Tài liệu", sourceId: docId, chunkId: null, title };
    setPanel({ refs: unique.length ? unique : [active], active, mark: "Đoạn có vấn đề" });
  }

  /* ---------------- filtering ---------------- */

  const matchesQuery = useCallback(
    (key: string, text: string) => {
      const q = query.trim();
      return !q || key === q || fold(text).includes(fold(q));
    },
    [query],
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
  const allKeys = [...conflicts.map((c) => c.key), ...duplicates.map((d) => d.key)];
  const allOpen = allKeys.length > 0 && allKeys.every((k) => openItems.has(k));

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
    const shownConflicts = conflicts;
    const shownDuplicates = duplicates;
    const addDoc = (id: string, title: string) => {
      const doc = docs.get(id);
      const existing = nodes.get(id);
      const weight = (existing?.weight ?? 0) + 1;
      nodes.set(id, {
        id,
        label: short(title, 40),
        kind: "document",
        weight,
        title: `${title}${doc?.departmentName ? ` · ${doc.departmentName}` : ""}`,
        alert: existing?.alert,
      });
      if (doc?.departmentId && doc.departmentName) {
        const deptId = `dept:${doc.departmentId}`;
        nodes.set(deptId, { id: deptId, label: doc.departmentName, kind: "department", weight: 2, title: `Phòng ban ${doc.departmentName}` });
        if (!edges.some((e) => e.id === `belongs|${id}`)) {
          edges.push({ id: `belongs|${id}`, source: id, target: deptId, label: "THUỘC", tone: "muted" });
        }
      }
    };
    for (const c of shownConflicts) {
      addDoc(c.leftSourceId, c.leftTitle);
      if (c.rightSourceId !== c.leftSourceId) addDoc(c.rightSourceId, c.rightTitle);
      if (c.status === "open") {
        for (const id of [c.leftSourceId, c.rightSourceId]) nodes.set(id, { ...nodes.get(id)!, alert: true });
      }
      const tid = topicId(c);
      const topicLabel = c.subject ?? "Mâu thuẫn";
      const t = nodes.get(tid);
      nodes.set(tid, {
        id: tid,
        label: topicLabel,
        kind: "topic",
        weight: (t?.weight ?? 0) + 1,
        title: `${c.subject ?? ""} · ${c.attribute ?? ""}`,
      });
      const tone = (sideId: string): ForceEdge["tone"] =>
        c.status === "open"
          ? "danger"
          : c.review?.correctSourceId === sideId
            ? "success"
            : "muted";
      edges.push(
        { id: `${c.key}|L`, source: c.leftSourceId, target: tid, label: c.leftText, tone: tone(c.leftSourceId), title: `${c.leftTitle}: ${c.leftText}` },
        { id: `${c.key}|R`, source: c.rightSourceId, target: tid, label: c.rightText, tone: tone(c.rightSourceId), title: `${c.rightTitle}: ${c.rightText}` },
      );
    }
    for (const d of shownDuplicates) {
      addDoc(d.leftSourceId, d.leftTitle);
      addDoc(d.rightSourceId, d.rightTitle);
      edges.push({
        id: d.key,
        source: d.leftSourceId,
        target: d.rightSourceId,
        label: `TRÙNG LẶP ${(d.similarity * 100).toFixed(0)}%`,
        tone: d.status === "open" ? "warning" : "muted",
        dashed: true,
        weight: 1 + Math.min(1.5, d.chunkPairs / 6),
        title: `${d.chunkPairs} cặp đoạn trùng`,
      });
    }
    return { nodes: [...nodes.values()], edges };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, kind, onlyReported, query]);

  function onGraphNode(node: ForceNode) {
    if (node.kind === "document") {
      setSelectedNode(node.id);
      openDocument(node.id, node.title?.split(" · ")[0] ?? node.label);
    } else if (node.kind === "topic") {
      setSelectedNode((cur) => (cur === node.id ? null : node.id));
    } else {
      setSelectedNode(null);
    }
  }

  function onGraphEdge(edge: ForceEdge) {
    const [key, side] = [edge.id.replace(/\|[LR]$/, ""), edge.id.slice(-1)];
    const c = data?.conflicts.find((x) => x.key === key);
    if (c) {
      openConflictSide(c, side === "L" ? "left" : "right");
      setOpenItems((s) => new Set(s).add(c.key));
      return;
    }
    const d = data?.duplicates.find((x) => x.key === edge.id);
    if (d) {
      void openDuplicateSide(d, "left");
      setOpenItems((s) => new Set(s).add(d.key));
    }
  }

  /* ---------------- render ---------------- */

  const sideBox = (
    side: { id: string; title: string; text: string },
    chosen: boolean,
    onOpen: () => void,
  ) => (
    <button
      type="button"
      onClick={onOpen}
      title="Mở đoạn nguồn"
      className={`block w-full rounded-lg border px-3 py-2 text-left transition hover:border-(--accent) ${
        chosen ? "border-(--success) bg-(--success-light)" : "border-(--line) bg-(--bg)"
      }`}
    >
      <span className="block font-medium">
        “{side.text}”{chosen ? <Check size={14} className="ml-1 inline text-(--success)" /> : null}
      </span>
      <span className="mt-1 block truncate text-xs text-(--muted)">{side.title}</span>
    </button>
  );

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-360 space-y-5 px-4 py-7 sm:px-7 lg:px-10 lg:py-10">
          {role === "admin" ? <AdminTabs /> : null}
          <header>
            <h1 className="text-2xl font-semibold tracking-tight">Chất lượng dữ liệu</h1>
            <p className="mt-1 text-sm text-(--muted)">
              Mâu thuẫn và tài liệu gần trùng lặp do hệ thống phát hiện. Xác nhận bản đúng để câu trả lời dùng giá trị đó,
              hoặc bỏ qua cảnh báo sai để nó không xuất hiện nữa. Bấm vào một bên hoặc một tài liệu trên đồ thị để xem đoạn nguồn.
              {role === "manager" ? " Bạn thấy các mục mà cả hai tài liệu đều thuộc phạm vi phòng ban của bạn." : ""}
            </p>
          </header>

          {/* Filters */}
          <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <div role="tablist" aria-label="Trạng thái" className="flex flex-wrap gap-1 rounded-xl border border-(--line) bg-(--bg-elev) p-1">
                {STATUS_TABS.map((tab) => (
                  <button
                    key={tab.value}
                    role="tab"
                    aria-selected={status === tab.value}
                    onClick={() => setStatus(tab.value)}
                    className={`rounded-lg px-3 py-1.5 text-sm transition ${
                      status === tab.value ? "bg-(--accent) font-semibold text-(--accent-fg)" : "text-(--muted) hover:bg-(--hover-bg)"
                    }`}
                  >
                    {tab.label} <span className="opacity-75">{count(tab.value)}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setOnlyReported((v) => !v)}
                aria-pressed={onlyReported}
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm transition ${
                  onlyReported ? "border-(--warning) bg-(--warning-light) font-semibold text-(--warning)" : "border-(--line) bg-(--bg-elev) text-(--muted) hover:bg-(--hover-bg)"
                }`}
              >
                <Flag size={14} /> Nhân viên báo cáo <span className="opacity-75">{data?.counts.reported ?? 0}</span>
              </button>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                aria-label="Loại vấn đề"
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
                className="rounded-lg border border-(--line) bg-(--input-bg) px-3 py-2 text-sm"
              >
                <option value="all">Mâu thuẫn và trùng lặp</option>
                <option value="conflict">Chỉ mâu thuẫn</option>
                <option value="duplicate">Chỉ trùng lặp</option>
              </select>
              <label className="relative">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-(--muted)" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Tìm tài liệu, chủ thể, giá trị…"
                  aria-label="Tìm trong danh sách"
                  className="w-full rounded-lg border border-(--line) bg-(--input-bg) py-2 pl-9 pr-8 text-sm sm:w-64"
                />
                {query ? (
                  <button type="button" onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-(--muted)" title="Xoá tìm kiếm">
                    <X size={14} />
                  </button>
                ) : null}
              </label>
              <button
                type="button"
                onClick={() => setOpenItems(allOpen ? new Set() : new Set(allKeys))}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-(--line) bg-(--bg-elev) px-3 py-2 text-sm text-(--muted) hover:bg-(--hover-bg)"
              >
                {allOpen ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                {allOpen ? "Thu gọn tất cả" : "Mở rộng tất cả"}
              </button>
            </div>
          </div>

          {error ? (
            <p role="alert" className="rounded-xl border border-(--danger)/40 bg-(--danger-light) p-3 text-sm text-(--danger)">
              {error}
            </p>
          ) : null}

          {/* Overall graph */}
          <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
            <SectionHeader
              title="Đồ thị quan hệ"
              subtitle="Tài liệu —giá trị→ chủ đề ←giá trị— tài liệu: hai cạnh đỏ vào cùng chủ đề là một mâu thuẫn. Nét đứt vàng: trùng lặp."
              open={sections.graph}
              onToggle={() => setSections((s) => ({ ...s, graph: !s.graph }))}
              icon={<Network size={18} className="shrink-0 text-(--accent)" />}
            />
            {sections.graph ? (
              <div className="border-t border-(--line) p-3 sm:p-4">
                {selectedNode ? (
                  <button
                    type="button"
                    onClick={() => setSelectedNode(null)}
                    className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-(--accent-light) px-3 py-1 text-xs font-medium text-(--accent)"
                  >
                    Đang lọc theo: {graph.nodes.find((n) => n.id === selectedNode)?.label ?? "nút đã chọn"} <X size={13} />
                  </button>
                ) : null}
                {data ? (
                  <ForceGraph
                    nodes={graph.nodes}
                    edges={graph.edges}
                    kinds={KINDS}
                    height={540}
                    selectedNodeId={selectedNode}
                    onNodeClick={onGraphNode}
                    onEdgeClick={onGraphEdge}
                    onBackgroundClick={() => setSelectedNode(null)}
                    emptyText="Không có vấn đề nào phù hợp bộ lọc."
                  />
                ) : (
                  <div className="h-[540px] animate-pulse rounded-xl bg-(--hover-bg)" />
                )}
              </div>
            ) : null}
          </section>

          {/* Conflicts */}
          {kind !== "duplicate" ? (
            <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
              <SectionHeader
                title={`Mâu thuẫn thông tin (${conflicts.length})`}
                open={sections.conflicts}
                onToggle={() => setSections((s) => ({ ...s, conflicts: !s.conflicts }))}
                icon={<AlertTriangle size={18} className="shrink-0 text-(--danger)" />}
              />
              {sections.conflicts ? (
                conflicts.length === 0 ? (
                  <p className="border-t border-(--line) px-4 py-6 text-sm text-(--muted) sm:px-6">Không có mâu thuẫn nào phù hợp bộ lọc.</p>
                ) : (
                  <ul className="divide-y divide-(--line) border-t border-(--line)">
                    {conflicts.map((c) => {
                      const sameDoc = c.leftSourceId === c.rightSourceId;
                      const busy = busyKey === c.key;
                      const expanded = openItems.has(c.key);
                      const topic = topics[c.key];
                      return (
                        <li key={c.key} className="text-sm">
                          <button
                            type="button"
                            onClick={() => toggleItem(c.key)}
                            aria-expanded={expanded}
                            className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-(--hover-bg)/50 sm:px-6"
                          >
                            <ChevronDown size={16} className={`shrink-0 text-(--muted) transition-transform ${expanded ? "" : "-rotate-90"}`} />
                            <span className="min-w-0 flex-1 truncate">
                              <span className="font-medium">{c.subject && c.attribute ? `${c.subject} · ${c.attribute}` : "Mâu thuẫn trong cùng tài liệu"}</span>
                              <span className="text-(--muted)"> — “{c.leftText}” ⟷ “{c.rightText}”</span>
                            </span>
                            {c.reports.length ? (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-(--warning-light) px-2 py-0.5 text-xs font-medium text-(--warning)">
                                <Flag size={11} /> {c.reports.length}
                              </span>
                            ) : null}
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[c.status].className}`}>
                              {STATUS_BADGE[c.status].label}
                            </span>
                          </button>
                          {expanded ? (
                            <div className="space-y-3 px-4 pb-4 sm:px-6 sm:pl-12">
                              <div className="grid gap-2 sm:grid-cols-2">
                                {sideBox({ id: c.leftSourceId, title: c.leftTitle, text: c.leftText }, c.review?.correctSourceId === c.leftSourceId, () => openConflictSide(c, "left"))}
                                {sideBox({ id: c.rightSourceId, title: c.rightTitle, text: c.rightText }, c.review?.correctSourceId === c.rightSourceId, () => openConflictSide(c, "right"))}
                              </div>
                              {c.reason ? <p className="text-xs text-(--muted)">{c.reason}</p> : null}
                              <Reports reports={c.reports} />
                              {c.review ? <ReviewLine review={c.review} conflict={c} /> : null}
                              <div className="flex flex-wrap items-center gap-2">
                                {c.status === "open" ? (
                                  <>
                                    {!sameDoc ? (
                                      <>
                                        <button disabled={busy} onClick={() => review("conflict", c.key, "resolve", c.leftSourceId)} className="rounded-lg border border-(--success)/50 px-2.5 py-1.5 text-xs font-medium text-(--success) hover:bg-(--success-light) disabled:opacity-50" title={c.leftTitle}>
                                          Bên A đúng
                                        </button>
                                        <button disabled={busy} onClick={() => review("conflict", c.key, "resolve", c.rightSourceId)} className="rounded-lg border border-(--success)/50 px-2.5 py-1.5 text-xs font-medium text-(--success) hover:bg-(--success-light) disabled:opacity-50" title={c.rightTitle}>
                                          Bên B đúng
                                        </button>
                                      </>
                                    ) : null}
                                    <button disabled={busy} onClick={() => review("conflict", c.key, "resolve")} className="rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium hover:bg-(--hover-bg) disabled:opacity-50">
                                      Đã xử lý
                                    </button>
                                    <button disabled={busy} onClick={() => review("conflict", c.key, "dismiss")} className="rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium text-(--muted) hover:bg-(--hover-bg) disabled:opacity-50">
                                      Không phải mâu thuẫn
                                    </button>
                                    <input
                                      value={notes[c.key] ?? ""}
                                      onChange={(e) => setNotes((n) => ({ ...n, [c.key]: e.target.value }))}
                                      placeholder="Ghi chú (tuỳ chọn)"
                                      aria-label="Ghi chú khi xử lý"
                                      className="min-w-0 flex-1 rounded-lg border border-(--line) bg-(--input-bg) px-2.5 py-1.5 text-xs sm:max-w-56"
                                    />
                                  </>
                                ) : (
                                  <button disabled={busy} onClick={() => review("conflict", c.key, "reopen")} className="inline-flex items-center gap-1 rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium hover:bg-(--hover-bg) disabled:opacity-50">
                                    <RotateCcw size={13} /> Mở lại
                                  </button>
                                )}
                                {c.subject && c.attribute ? (
                                  <button
                                    onClick={() => {
                                      toggleDetail(c.key, "graph");
                                      void loadTopic(c);
                                    }}
                                    className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-(--accent) hover:bg-(--accent-light)"
                                    aria-expanded={detail[c.key] === "graph"}
                                  >
                                    <Network size={13} /> {detail[c.key] === "graph" ? "Ẩn đồ thị" : "Đồ thị tri thức"}
                                  </button>
                                ) : null}
                              </div>
                              {detail[c.key] === "graph" ? (
                                <div>
                                  <p className="mb-2 text-xs text-(--muted)">
                                    Mọi tài liệu có dữ kiện về “{c.subject} · {c.attribute}” trong đồ thị tri thức; nhãn cạnh là giá trị tài liệu đó nêu.
                                    Bấm vào một tài liệu để xem đoạn nguồn.
                                  </p>
                                  {typeof topic === "string" ? (
                                    <p className="text-sm text-(--danger)">{topic}</p>
                                  ) : topic ? (
                                    <TopicGraph
                                      conflict={c}
                                      facts={topic}
                                      onOpen={(fact) => {
                                        const refs: SourceRef[] = topic
                                          .filter((f, i) => topic.findIndex((x) => x.sourceId === f.sourceId) === i)
                                          .map((f) => ({ key: `${c.key}|${f.sourceId}`, label: short(f.value, 16), sourceId: f.sourceId, chunkId: f.chunkId, title: f.title }));
                                        setPanel({ refs, active: refs.find((r) => r.sourceId === fact.sourceId) ?? refs[0], mark: "Đoạn nêu giá trị" });
                                      }}
                                    />
                                  ) : (
                                    <div className="h-72 animate-pulse rounded-xl bg-(--hover-bg)" />
                                  )}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : null}
            </section>
          ) : null}

          {/* Duplicates */}
          {kind !== "conflict" ? (
            <section className="overflow-hidden rounded-2xl border border-(--line) bg-(--bg-elev)">
              <SectionHeader
                title={`Tài liệu gần trùng lặp (${duplicates.length})`}
                subtitle="Cùng nội dung và cùng số liệu (embedding ≥ 92%, ≥ 80% từ chung)."
                open={sections.duplicates}
                onToggle={() => setSections((s) => ({ ...s, duplicates: !s.duplicates }))}
                icon={<Copy size={18} className="shrink-0 text-(--warning)" />}
              />
              {sections.duplicates ? (
                duplicates.length === 0 ? (
                  <p className="border-t border-(--line) px-4 py-6 text-sm text-(--muted) sm:px-6">Không có cặp trùng lặp nào phù hợp bộ lọc.</p>
                ) : (
                  <ul className="divide-y divide-(--line) border-t border-(--line)">
                    {duplicates.map((d) => {
                      const busy = busyKey === d.key;
                      const expanded = openItems.has(d.key);
                      const list = pairs[d.key];
                      return (
                        <li key={d.key} className="text-sm">
                          <button
                            type="button"
                            onClick={() => toggleItem(d.key)}
                            aria-expanded={expanded}
                            className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-(--hover-bg)/50 sm:px-6"
                          >
                            <ChevronDown size={16} className={`shrink-0 text-(--muted) transition-transform ${expanded ? "" : "-rotate-90"}`} />
                            <span className="min-w-0 flex-1 truncate">
                              <span className="font-medium">{d.leftTitle}</span>
                              <span className="text-(--muted)"> ↔ </span>
                              <span className="font-medium">{d.rightTitle}</span>
                            </span>
                            {d.reports.length ? (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-(--warning-light) px-2 py-0.5 text-xs font-medium text-(--warning)">
                                <Flag size={11} /> {d.reports.length}
                              </span>
                            ) : null}
                            <span className="hidden shrink-0 rounded-full bg-(--warning-light) px-2.5 py-0.5 text-xs font-medium text-(--warning) sm:inline">
                              {(d.similarity * 100).toFixed(1)}% · {d.chunkPairs} cặp đoạn
                            </span>
                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE[d.status].className}`}>
                              {STATUS_BADGE[d.status].label}
                            </span>
                          </button>
                          {expanded ? (
                            <div className="space-y-3 px-4 pb-4 sm:px-6 sm:pl-12">
                              <div className="grid gap-2 sm:grid-cols-2">
                                {sideBox({ id: d.leftSourceId, title: d.leftTitle, text: "Bên A" }, false, () => void openDuplicateSide(d, "left"))}
                                {sideBox({ id: d.rightSourceId, title: d.rightTitle, text: "Bên B" }, false, () => void openDuplicateSide(d, "right"))}
                              </div>
                              <Reports reports={d.reports} />
                              {d.review ? <ReviewLine review={d.review} /> : null}
                              <div className="flex flex-wrap items-center gap-2">
                                {d.status === "open" ? (
                                  <>
                                    <button disabled={busy} onClick={() => review("duplicate", d.key, "resolve")} className="rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium hover:bg-(--hover-bg) disabled:opacity-50">
                                      Đã xử lý
                                    </button>
                                    <button disabled={busy} onClick={() => review("duplicate", d.key, "dismiss")} className="rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium text-(--muted) hover:bg-(--hover-bg) disabled:opacity-50">
                                      Giữ cả hai
                                    </button>
                                    {[
                                      { id: d.leftSourceId, title: d.leftTitle, label: "Xoá bên A" },
                                      { id: d.rightSourceId, title: d.rightTitle, label: "Xoá bên B" },
                                    ].map((side) => (
                                      <button key={side.id} disabled={busy} onClick={() => deleteDocument(side.id, side.title, d.key)} title={side.title} className="inline-flex items-center gap-1 rounded-lg border border-(--danger)/40 px-2.5 py-1.5 text-xs font-medium text-(--danger) hover:bg-(--danger-light) disabled:opacity-50">
                                        <Trash2 size={13} /> {side.label}
                                      </button>
                                    ))}
                                    <input
                                      value={notes[d.key] ?? ""}
                                      onChange={(e) => setNotes((n) => ({ ...n, [d.key]: e.target.value }))}
                                      placeholder="Ghi chú (tuỳ chọn)"
                                      aria-label="Ghi chú khi xử lý"
                                      className="min-w-0 flex-1 rounded-lg border border-(--line) bg-(--input-bg) px-2.5 py-1.5 text-xs sm:max-w-56"
                                    />
                                  </>
                                ) : (
                                  <button disabled={busy} onClick={() => review("duplicate", d.key, "reopen")} className="inline-flex items-center gap-1 rounded-lg border border-(--line) px-2.5 py-1.5 text-xs font-medium hover:bg-(--hover-bg) disabled:opacity-50">
                                    <RotateCcw size={13} /> Mở lại
                                  </button>
                                )}
                                <button
                                  onClick={() => {
                                    toggleDetail(d.key, "compare");
                                    void loadPairs(d);
                                  }}
                                  className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-(--accent) hover:bg-(--accent-light)"
                                  aria-expanded={detail[d.key] === "compare"}
                                >
                                  <GitCompare size={13} /> {detail[d.key] === "compare" ? "Ẩn so sánh" : "So sánh nội dung"}
                                </button>
                              </div>
                              {detail[d.key] === "compare" ? (
                                typeof list === "string" ? (
                                  <p className="text-sm text-(--danger)">{list}</p>
                                ) : list ? (
                                  <div className="space-y-2">
                                    {list.map((p, i) => (
                                      <div key={i} className="grid gap-2 rounded-xl border border-(--line) bg-(--bg) p-3 sm:grid-cols-2">
                                        <p className="col-span-full text-xs font-medium text-(--warning)">Cặp {i + 1} · giống {(p.similarity * 100).toFixed(1)}%</p>
                                        <p className="max-h-40 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.left.content}</p>
                                        <p className="max-h-40 overflow-auto whitespace-pre-wrap text-xs leading-5">{p.right.content}</p>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="h-24 animate-pulse rounded-lg bg-(--hover-bg)" />
                                )
                              ) : null}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : null}
            </section>
          ) : null}

          {role !== "admin" ? (
            <p className="text-xs text-(--muted)">
              Cần quyền quản trị để xoá tài liệu của người khác. <Link href="/documents" className="text-(--accent) hover:underline">Về danh sách tài liệu</Link>
            </p>
          ) : null}
        </div>
      </div>

      {panel ? (
        <SourcePanel
          refs={panel.refs}
          active={panel.active}
          onSelectRef={(ref) => setPanel((p) => (p ? { ...p, active: ref } : p))}
          onClose={() => setPanel(null)}
          markText={(ref) => `${panel.mark} [${ref.label}]`}
          markedFilterLabel="Chỉ đoạn liên quan"
        />
      ) : null}
    </div>
  );
}

/** One conflict in the knowledge graph: topic in the centre, each document's value on its edge. */
function TopicGraph({
  conflict,
  facts,
  onOpen,
}: {
  conflict: Conflict;
  facts: TopicFact[];
  onOpen: (fact: TopicFact) => void;
}) {
  const { nodes, edges } = useMemo(() => {
    const center = "topic";
    const ns: ForceNode[] = [
      { id: center, label: conflict.subject ?? "Chủ đề", kind: "topic", weight: 3, title: `${conflict.subject} · ${conflict.attribute}` },
    ];
    const es: ForceEdge[] = [];
    const seen = new Set<string>();
    for (const f of facts) {
      if (seen.has(f.sourceId)) continue;
      seen.add(f.sourceId);
      const involved = f.sourceId === conflict.leftSourceId || f.sourceId === conflict.rightSourceId;
      ns.push({ id: f.sourceId, label: short(f.title, 40), kind: involved ? "conflict" : "document", weight: involved ? 2 : 1, title: `${f.title}: ${f.value}` });
      es.push({
        id: `fact|${f.sourceId}`,
        source: f.sourceId,
        target: center,
        label: f.value,
        tone: involved ? (conflict.review?.correctSourceId === f.sourceId ? "success" : "danger") : "default",
        title: `${f.title}: ${f.value}`,
      });
    }
    return { nodes: ns, edges: es };
  }, [conflict, facts]);
  if (facts.length === 0) return <p className="text-sm text-(--muted)">Đồ thị tri thức chưa có dữ kiện cho chủ đề này.</p>;
  return (
    <ForceGraph
      nodes={nodes}
      edges={edges}
      kinds={TOPIC_KINDS}
      height={380}
      onNodeClick={(node) => {
        const fact = facts.find((f) => f.sourceId === node.id);
        if (fact) onOpen(fact);
      }}
      onEdgeClick={(edge) => {
        const fact = facts.find((f) => `fact|${f.sourceId}` === edge.id);
        if (fact) onOpen(fact);
      }}
    />
  );
}
