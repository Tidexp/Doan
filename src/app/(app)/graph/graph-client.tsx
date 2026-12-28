"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Layers, Network, RefreshCw, Share2, Waypoints } from "lucide-react";
import { ForceGraph, NEO_COLORS, type ForceEdge, type ForceNode, type NodeKind } from "@/components/force-graph";
import { SourcePanel, type SourceRef } from "@/components/source-panel";

type View = "communities" | "entities" | "documents" | "document";
type GNode = ForceNode & { sourceId?: string; chunkId?: string };
type Finding = { summary: string; explanation: string; sourceIds: string[]; chunkIds: string[] };
type CommunityInfo = { id: string; level: number; title: string; summary: string; rating: number; size: number; findings: Finding[] };
type Payload = { nodes: GNode[]; edges: ForceEdge[]; info?: { communities?: CommunityInfo[] | Record<string, string> } };
type Build = { status: string; startedAt: string; finishedAt: string | null; stats: Record<string, unknown> | null; error: string | null } | null;

const VIEWS: Array<{ value: View; label: string; icon: typeof Network; hint: string }> = [
  { value: "communities", label: "Cộng đồng", icon: Layers, hint: "Bản đồ chủ đề: các cộng đồng Leiden của đồ thị khái niệm, nối theo số quan hệ giữa chúng." },
  { value: "entities", label: "Thực thể", icon: Network, hint: "Đồ thị khái niệm: thực thể và quan hệ trích từ tài liệu, tô màu theo cộng đồng." },
  { value: "documents", label: "Tài liệu ↔ tài liệu", icon: Share2, hint: "Quan hệ giữa các tài liệu: khái niệm dùng chung (trọng số IDF), mâu thuẫn, trùng lặp." },
  { value: "document", label: "Trong một tài liệu", icon: Waypoints, hint: "Cấu trúc một tài liệu: các Điều, thực thể được nhắc, quan hệ, quy định và mâu thuẫn nội bộ." },
];

const PALETTE = [NEO_COLORS.orange, NEO_COLORS.blue, NEO_COLORS.green, NEO_COLORS.purple, NEO_COLORS.yellow, NEO_COLORS.steel, NEO_COLORS.red, "#4FB3A9", "#E68FAC", "#A3A847", "#8E7CC3", "#D98E48"];

const DOC_KINDS: Record<string, NodeKind> = {
  document: { label: "Tài liệu", color: NEO_COLORS.orange },
  section: { label: "Điều / mục", color: NEO_COLORS.beige, text: "#3b3226" },
  entity: { label: "Thực thể", color: NEO_COLORS.blue },
  fact: { label: "Quy định / số liệu", color: NEO_COLORS.green, text: "#1f3b23" },
  conflict: { label: "Mâu thuẫn nội bộ", color: NEO_COLORS.red },
};

const LEVEL_KINDS: Record<string, NodeKind> = {
  level0: { label: "Cộng đồng cấp 0", color: NEO_COLORS.purple },
  level1: { label: "Cộng đồng cấp 1", color: NEO_COLORS.blue },
  level2: { label: "Cộng đồng cấp 2", color: NEO_COLORS.green, text: "#1f3b23" },
};

export default function GraphClient({ role, initialView, initialDocument }: { role: string; initialView?: string; initialDocument?: string }) {
  const [view, setView] = useState<View>((VIEWS.find((v) => v.value === initialView)?.value ?? "communities") as View);
  const [depth, setDepth] = useState(0);
  const [community, setCommunity] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(initialDocument ?? null);
  const [documents, setDocuments] = useState<Array<{ id: string; title: string }>>([]);
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ node?: GNode; edge?: ForceEdge } | null>(null);
  const [panel, setPanel] = useState<{ refs: SourceRef[]; active: SourceRef } | null>(null);
  const [build, setBuild] = useState<Build>(null);
  const [building, setBuilding] = useState(false);

  useEffect(() => {
    fetch("/api/documents")
      .then((r) => r.json())
      .then((j) => setDocuments((j.sources ?? []).filter((s: { status: string }) => s.status === "completed").map((s: { id: string; title: string }) => ({ id: s.id, title: s.title }))))
      .catch(() => undefined);
  }, []);

  const refreshBuild = useCallback(async () => {
    const r = await fetch("/api/graph/build");
    if (r.ok) setBuild((await r.json()).build);
  }, []);
  useEffect(() => {
    void refreshBuild();
  }, [refreshBuild]);
  useEffect(() => {
    if (build?.status !== "running") return;
    const t = setInterval(() => void refreshBuild(), 5000);
    return () => clearInterval(t);
  }, [build?.status, refreshBuild]);

  const load = useCallback(async () => {
    if (view === "document" && !documentId) {
      setData({ nodes: [], edges: [] });
      return;
    }
    setData(null);
    setError("");
    setSelected(null);
    const params = new URLSearchParams({ view });
    if (view === "communities") params.set("depth", String(depth));
    if (view === "entities" && community) params.set("community", community);
    if (view === "document" && documentId) params.set("id", documentId);
    try {
      const r = await fetch(`/api/graph?${params}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Không tải được đồ thị.");
      setData(j);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không tải được đồ thị.");
      setData({ nodes: [], edges: [] });
    }
  }, [view, depth, community, documentId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Colours for the current view's node kinds. */
  const kinds = useMemo<Record<string, NodeKind>>(() => {
    if (view === "document") return DOC_KINDS;
    if (view === "communities") return LEVEL_KINDS;
    const groups = [...new Set((data?.nodes ?? []).map((n) => n.kind))].sort();
    const titles = view === "entities" && data?.info?.communities && !Array.isArray(data.info.communities) ? data.info.communities : {};
    return Object.fromEntries(
      groups.map((g, i) => [
        g,
        {
          label: view === "entities" ? (g === "none" ? "Chưa vào cộng đồng" : ((titles as Record<string, string>)[g] ?? g)).slice(0, 28) : g,
          color: g === "none" ? "#A5ABB6" : PALETTE[i % PALETTE.length],
        },
      ]),
    );
  }, [view, data]);

  const communities = Array.isArray(data?.info?.communities) ? (data!.info!.communities as CommunityInfo[]) : [];
  const selectedCommunity = selected?.node && view === "communities" ? communities.find((c) => c.id === selected.node!.id) : undefined;
  const titleOf = useCallback((id: string) => documents.find((d) => d.id === id)?.title ?? "Tài liệu", [documents]);

  /** Open one of the passages a finding rests on; the others are the panel's tabs. */
  function openFinding(c: CommunityInfo, f: Finding, passage: number) {
    const refs: SourceRef[] = f.sourceIds.map((s, i) => ({
      key: `${c.id}|${f.chunkIds[i] || s}`,
      label: `Đ${i + 1}`,
      sourceId: s,
      chunkId: f.chunkIds[i] || null,
      title: titleOf(s),
    }));
    setPanel({ refs, active: refs[passage] });
  }

  function onNode(node: ForceNode) {
    const n = node as GNode;
    setSelected({ node: n });
    if (view === "documents" && n.sourceId) {
      const ref: SourceRef = { key: n.id, label: "Tài liệu", sourceId: n.sourceId, chunkId: null, title: n.label };
      setPanel({ refs: [ref], active: ref });
    }
    if (view === "document" && n.sourceId) {
      const ref: SourceRef = { key: n.id, label: n.kind === "section" ? "Điều" : "Đoạn", sourceId: n.sourceId, chunkId: n.chunkId ?? null, title: titleOf(n.sourceId) };
      setPanel({ refs: [ref], active: ref });
    }
  }

  async function rebuild() {
    if (!window.confirm("Xây dựng lại cộng đồng và báo cáo của đồ thị tri thức? Việc này chạy nền và dùng hạn mức LLM (các báo cáo không đổi được giữ lại).")) return;
    setBuilding(true);
    try {
      const r = await fetch("/api/graph/build", { method: "POST" });
      if (!r.ok) throw new Error((await r.json()).error ?? "Không khởi động được.");
      await refreshBuild();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không khởi động được.");
    } finally {
      setBuilding(false);
    }
  }

  const current = VIEWS.find((v) => v.value === view)!;
  const stats = build?.stats as { communities?: { total?: number; failed?: number }; modularity?: number; graph?: { nodes?: number; edges?: number } } | null;

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-360 space-y-5 px-4 py-7 sm:px-7 lg:px-10 lg:py-10">
          <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Đồ thị tri thức</h1>
              <p className="mt-1 max-w-3xl text-sm text-(--muted)">
                GraphRAG: thực thể và quan hệ trích từ tài liệu, gom thành cộng đồng chủ đề bằng thuật toán Leiden; mỗi cộng
                đồng có báo cáo tóm tắt dùng để trả lời các câu hỏi tổng quát. Bạn chỉ thấy phần thuộc các tài liệu mình được xem.
              </p>
            </div>
            {role === "admin" ? (
              <div className="flex shrink-0 flex-col items-start gap-1 sm:items-end">
                <button
                  type="button"
                  onClick={rebuild}
                  disabled={building || build?.status === "running"}
                  className="inline-flex items-center gap-2 rounded-lg bg-(--accent) px-3 py-2 text-sm font-semibold text-(--accent-fg) disabled:opacity-50"
                >
                  <RefreshCw size={15} className={build?.status === "running" ? "animate-spin" : ""} />
                  {build?.status === "running" ? "Đang xây dựng…" : "Xây dựng lại cộng đồng"}
                </button>
                {build ? (
                  <p className="max-w-sm text-xs text-(--muted) sm:text-right">
                    {build.status === "failed" ? `Lần gần nhất lỗi: ${build.error}` : null}
                    {build.status === "done" && build.finishedAt
                      ? `Lần gần nhất: ${new Date(build.finishedAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}${stats?.communities?.total ? ` · ${stats.communities.total} cộng đồng` : ""}${stats?.communities?.failed ? ` (${stats.communities.failed} chưa viết được báo cáo)` : ""}${typeof stats?.modularity === "number" ? ` · modularity ${stats.modularity.toFixed(3)}` : ""}`
                      : null}
                  </p>
                ) : null}
              </div>
            ) : null}
          </header>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div role="tablist" aria-label="Góc nhìn" className="flex flex-wrap gap-1 rounded-xl border border-(--line) bg-(--bg-elev) p-1">
              {VIEWS.map((v) => {
                const Icon = v.icon;
                return (
                  <button
                    key={v.value}
                    role="tab"
                    aria-selected={view === v.value}
                    onClick={() => {
                      setView(v.value);
                      setPanel(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${
                      view === v.value ? "bg-(--accent) font-semibold text-(--accent-fg)" : "text-(--muted) hover:bg-(--hover-bg)"
                    }`}
                  >
                    <Icon size={15} /> {v.label}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {view === "communities" ? (
                <select aria-label="Cấp cộng đồng" value={depth} onChange={(e) => setDepth(Number(e.target.value))} className="rounded-lg border border-(--line) bg-(--input-bg) px-3 py-2 text-sm">
                  <option value={0}>Cấp 0 — chủ đề lớn</option>
                  <option value={1}>Cấp 1 — chi tiết hơn</option>
                  <option value={2}>Cấp 2 — chi tiết nhất</option>
                </select>
              ) : null}
              {view === "entities" && community ? (
                <button type="button" onClick={() => setCommunity(null)} className="rounded-full bg-(--accent-light) px-3 py-1 text-xs font-medium text-(--accent)">
                  Chỉ cộng đồng: {communities.find((c) => c.id === community)?.title ?? community} ✕
                </button>
              ) : null}
              {view === "document" ? (
                <select
                  aria-label="Chọn tài liệu"
                  value={documentId ?? ""}
                  onChange={(e) => setDocumentId(e.target.value || null)}
                  className="max-w-80 rounded-lg border border-(--line) bg-(--input-bg) px-3 py-2 text-sm"
                >
                  <option value="">Chọn tài liệu…</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          <p className="text-sm text-(--muted)">{current.hint}</p>
          {error ? <p role="alert" className="rounded-xl border border-(--danger)/40 bg-(--danger-light) p-3 text-sm text-(--danger)">{error}</p> : null}

          {data ? (
            <ForceGraph
              nodes={data.nodes}
              edges={data.edges}
              kinds={kinds}
              height={600}
              selectedNodeId={selected?.node?.id ?? null}
              selectedEdgeId={selected?.edge?.id ?? null}
              onNodeClick={onNode}
              onEdgeClick={(edge) => setSelected({ edge })}
              onBackgroundClick={() => setSelected(null)}
              emptyText={
                view === "document" && !documentId
                  ? "Chọn một tài liệu để xem cấu trúc bên trong."
                  : view === "communities"
                    ? "Chưa có cộng đồng. Quản trị viên cần chạy “Xây dựng lại cộng đồng”."
                    : "Không có dữ liệu để hiển thị."
              }
            />
          ) : (
            <div className="h-[600px] animate-pulse rounded-xl bg-(--hover-bg)" />
          )}

          {/* Details of the selection */}
          {selectedCommunity ? (
            <section className="space-y-3 rounded-2xl border border-(--line) bg-(--bg-elev) p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{selectedCommunity.title}</h2>
                  <p className="text-xs text-(--muted)">
                    Cấp {selectedCommunity.level} · {selectedCommunity.size} khái niệm · mức quan trọng {selectedCommunity.rating}/10
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCommunity(selectedCommunity.id);
                    setView("entities");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-(--line) px-3 py-1.5 text-xs font-medium hover:bg-(--hover-bg)"
                >
                  <Network size={13} /> Xem thực thể của cộng đồng
                </button>
              </div>
              {selectedCommunity.summary ? <p className="text-sm leading-6">{selectedCommunity.summary}</p> : null}
              <ul className="space-y-2">
                {selectedCommunity.findings.map((f, i) => (
                  <li key={i} className="rounded-lg border border-(--line) bg-(--bg) px-3 py-2 text-sm">
                    <p className="font-medium">{f.summary}</p>
                    {f.explanation ? <p className="mt-0.5 text-xs leading-5 text-(--muted)">{f.explanation}</p> : null}
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {f.sourceIds.map((s, j) => (
                        <button
                          key={j}
                          type="button"
                          onClick={() => openFinding(selectedCommunity, f, j)}
                          className="inline-flex max-w-72 items-center gap-1 truncate rounded-full border border-(--line) px-2 py-0.5 text-xs text-(--muted) hover:border-(--accent) hover:text-(--accent)"
                          title={titleOf(s)}
                        >
                          <FileText size={11} /> Đ{j + 1} · {titleOf(s)}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : selected?.node || selected?.edge ? (
            <section className="rounded-2xl border border-(--line) bg-(--bg-elev) p-4 text-sm sm:p-5">
              <p className="font-medium">{selected.node?.label ?? selected.edge?.label}</p>
              <p className="mt-1 whitespace-pre-line text-xs leading-5 text-(--muted)">{selected.node?.title ?? selected.edge?.title}</p>
              {view === "documents" && selected.node?.sourceId ? (
                <button
                  type="button"
                  onClick={() => {
                    setDocumentId(selected.node!.sourceId!);
                    setView("document");
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-(--line) px-3 py-1.5 text-xs font-medium hover:bg-(--hover-bg)"
                >
                  <Waypoints size={13} /> Xem đồ thị bên trong tài liệu
                </button>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>

      {panel ? (
        <SourcePanel
          refs={panel.refs}
          active={panel.active}
          onSelectRef={(ref) => setPanel((p) => (p ? { ...p, active: ref } : p))}
          onClose={() => setPanel(null)}
          markText={(ref) => `Đoạn liên quan [${ref.label}]`}
          markedFilterLabel="Chỉ đoạn liên quan"
        />
      ) : null}
    </div>
  );
}
