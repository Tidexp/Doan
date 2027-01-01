"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { DocTitle } from "@/components/doc-title";
import { useFileColour } from "@/components/file-colours";
import { ForceGraph, type ForceEdge, type ForceNode, type NodeKind } from "@/components/force-graph";
import { SourcePanel, type SourceRef } from "@/components/source-panel";
import { splitTitle } from "@/lib/library";

type View = "communities" | "entities" | "documents" | "document";
type GNode = ForceNode & { sourceId?: string; chunkId?: string };
type Finding = { summary: string; explanation: string; sourceIds: string[]; chunkIds: string[] };
type CommunityInfo = { id: string; level: number; title: string; summary: string; rating: number; size: number; findings: Finding[] };
type Payload = { nodes: GNode[]; edges: ForceEdge[]; info?: { communities?: CommunityInfo[] | Record<string, string> } };
type Build = { status: string; startedAt: string; finishedAt: string | null; stats: Record<string, unknown> | null; error: string | null } | null;

type Doc = { id: string; title: string; status: string; departmentId: string | null; departmentName: string | null };

const VIEWS: Array<{ value: View; label: string; hint: string }> = [
  {
    value: "communities",
    label: "Chủ đề",
    hint: "Các khái niệm hay đi cùng nhau được thuật toán Leiden gom thành từng chủ đề. Chủ đề càng lớn thì điểm càng to.",
  },
  {
    value: "entities",
    label: "Khái niệm",
    hint: "Khái niệm và quan hệ rút ra từ văn bản. Khái niệm cùng màu thuộc cùng một chủ đề.",
  },
  {
    value: "documents",
    label: "Giữa các văn bản",
    hint: "Hai văn bản nối với nhau khi cùng nhắc tới một khái niệm ít gặp. Nét đỏ là mâu thuẫn, nét đứt là gần trùng nhau.",
  },
  {
    value: "document",
    label: "Trong một văn bản",
    hint: "Các mục của một văn bản, khái niệm được nhắc tới và số liệu mà nó quy định.",
  },
];

const LEVEL_KINDS: Record<string, NodeKind> = {
  level0: { label: "Chủ đề lớn", color: "var(--accent)" },
  level1: { label: "Chủ đề con", color: "var(--file-3)" },
  level2: { label: "Chủ đề nhỏ nhất", color: "var(--file-2)" },
};

/** As many topics get a colour of their own; more could not be told apart. */
const COLOURS = 8;
/** "Quy chế công tác phí" over "Hà Nội". */
const inTwoLines = (title: string) => {
  const { name, unit } = splitTitle(title);
  return unit ? `${name}\n${unit}` : name;
};

export default function GraphClient({ role, initialView, initialDocument }: { role: string; initialView?: string; initialDocument?: string }) {
  const [view, setView] = useState<View>((VIEWS.find((v) => v.value === initialView)?.value ?? "communities") as View);
  const [depth, setDepth] = useState(0);
  const [community, setCommunity] = useState<string | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(initialDocument ?? null);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const fileColour = useFileColour();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<{ node?: GNode; edge?: ForceEdge } | null>(null);
  const [panel, setPanel] = useState<{ refs: SourceRef[]; active: SourceRef } | null>(null);
  const [build, setBuild] = useState<Build>(null);
  const [building, setBuilding] = useState(false);

  useEffect(() => {
    fetch("/api/documents")
      .then((r) => r.json())
      .then((j: { sources?: Doc[] }) =>
        setDocuments((j.sources ?? []).filter((s) => s.status === "completed").sort((a, b) => a.title.localeCompare(b.title, "vi"))),
      )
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

  /** The points as they are drawn, and what their colours mean. */
  const { nodes, kinds } = useMemo<{ nodes: GNode[]; kinds: Record<string, NodeKind> }>(() => {
    const given = data?.nodes ?? [];
    if (view === "communities") return { nodes: given, kinds: LEVEL_KINDS };
    const named = given.map((n) => (n.kind === "document" || view === "documents" ? { ...n, label: inTwoLines(n.label) } : n));
    if (view === "document") {
      return {
        nodes: named,
        kinds: {
          document: { label: "Văn bản", color: fileColour(documents.find((d) => d.id === documentId)?.departmentId), shape: "file" },
          section: { label: "Điều, mục", color: "var(--accent)" },
          entity: { label: "Khái niệm", color: "var(--file-3)" },
          fact: { label: "Số liệu quy định", color: "var(--file-2)" },
          conflict: { label: "Mâu thuẫn trong văn bản", color: "var(--danger)" },
        },
      };
    }
    if (view === "documents") {
      const names = [...new Set(named.map((n) => n.kind))].sort((a, b) => a.localeCompare(b, "vi"));
      const colour = (name: string) => fileColour(documents.find((d) => d.departmentName === name)?.departmentId);
      return { nodes: named, kinds: Object.fromEntries(names.map((name) => [name, { label: name, color: colour(name), shape: "file" as const }])) };
    }
    const titles = data?.info?.communities && !Array.isArray(data.info.communities) ? data.info.communities : {};
    const sizes = new Map<string, number>();
    for (const n of named) if (n.kind !== "none") sizes.set(n.kind, (sizes.get(n.kind) ?? 0) + 1);
    const largest = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, COLOURS).map(([id]) => id);
    const short = (title: string) => (title.length > 34 ? `${title.slice(0, 33).trimEnd()}…` : title);
    return {
      nodes: named.map((n) => (largest.includes(n.kind) ? n : { ...n, kind: "other" })),
      kinds: {
        ...Object.fromEntries(largest.map((id, i) => [id, { label: short(titles[id] ?? id), color: `var(--file-${i + 1})` }])),
        other: { label: largest.length ? "Chủ đề khác" : "Khái niệm", color: "var(--file-0)" },
      },
    };
  }, [view, data, documents, documentId, fileColour]);

  const communities = Array.isArray(data?.info?.communities) ? (data!.info!.communities as CommunityInfo[]) : [];
  const selectedCommunity = selected?.node && view === "communities" ? communities.find((c) => c.id === selected.node!.id) : undefined;
  const titleOf = (id: string) => documents.find((d) => d.id === id)?.title ?? "Văn bản";
  const nameOf = (id: string) => data?.nodes.find((n) => n.id === id)?.label ?? "";

  /** Open one of the passages a finding rests on; the others are the panel's tabs. */
  function openFinding(c: CommunityInfo, f: Finding, passage: number) {
    const refs: SourceRef[] = f.sourceIds.map((s, i) => ({
      key: `${c.id}|${f.chunkIds[i] || s}`,
      label: `${i + 1}`,
      sourceId: s,
      chunkId: f.chunkIds[i] || null,
      title: titleOf(s),
      quoted: `${f.summary}\n${f.explanation}`,
    }));
    setPanel({ refs, active: refs[passage] });
  }

  function onNode(node: ForceNode) {
    const n = node as GNode;
    setSelected({ node: n });
    if (view === "documents" && n.sourceId) {
      const ref: SourceRef = { key: n.id, label: "", sourceId: n.sourceId, chunkId: null, title: titleOf(n.sourceId) };
      setPanel({ refs: [ref], active: ref });
    }
    if (view === "document" && n.sourceId) {
      const ref: SourceRef = { key: n.id, label: "", sourceId: n.sourceId, chunkId: n.chunkId ?? null, title: titleOf(n.sourceId), quoted: n.kind === "fact" ? n.label : "" };
      setPanel({ refs: [ref], active: ref });
    }
  }

  async function rebuild() {
    if (!window.confirm("Gom lại chủ đề và viết lại báo cáo của đồ thị? Việc này chạy nền và dùng hạn mức AI. Báo cáo nào không đổi thì giữ nguyên.")) return;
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

  const lastBuild =
    build?.status === "failed"
      ? `Lần gần nhất lỗi: ${build.error}`
      : build?.status === "done" && build.finishedAt
        ? [
            `Lần gần nhất ${new Date(build.finishedAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}`,
            stats?.communities?.total ? `${stats.communities.total} chủ đề` : "",
            stats?.communities?.failed ? `${stats.communities.failed} chưa viết được báo cáo` : "",
            typeof stats?.modularity === "number" ? `modularity ${stats.modularity.toFixed(3)}` : "",
          ]
            .filter(Boolean)
            .join(", ")
        : "";

  return (
    <div className="flex h-full min-h-0">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="page-pad">
          <header className="flex flex-wrap items-start justify-between gap-x-10 gap-y-4">
            <div className="max-w-[62ch]">
              <h1 className="display-title text-[28px] sm:text-4xl">Đồ thị tri thức</h1>
              <p className="mt-2 text-(--text-secondary)">
                Những gì các văn bản cùng nói tới và nối với nhau ra sao. Bạn chỉ thấy phần thuộc các văn bản mình được xem.
              </p>
            </div>
            {role === "admin" ? (
              <div className="sm:text-right">
                <button type="button" onClick={rebuild} disabled={building || build?.status === "running"} className="btn-ghost">
                  <RefreshCw size={16} className={build?.status === "running" ? "animate-spin" : ""} />
                  {build?.status === "running" ? "Đang gom chủ đề…" : "Gom lại chủ đề"}
                </button>
                {lastBuild ? <p className="mt-1.5 max-w-xs text-xs text-(--text-tertiary)">{lastBuild}</p> : null}
              </div>
            ) : null}
          </header>

          <div className="mt-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b-2 border-(--text)">
            <div role="tablist" aria-label="Cách xem" className="flex gap-6 overflow-x-auto">
              {VIEWS.map((v) => (
                <button
                  key={v.value}
                  type="button"
                  role="tab"
                  aria-selected={view === v.value}
                  onClick={() => {
                    setView(v.value);
                    setPanel(null);
                  }}
                  className="tab whitespace-nowrap"
                >
                  {v.label}
                </button>
              ))}
            </div>
            <div className="w-full pb-2 sm:w-auto">
              {view === "communities" ? (
                <select aria-label="Độ chi tiết" value={depth} onChange={(e) => setDepth(Number(e.target.value))} className="field py-1.5 text-sm">
                  <option value={0}>Chủ đề lớn</option>
                  <option value={1}>Chi tiết hơn</option>
                  <option value={2}>Chi tiết nhất</option>
                </select>
              ) : null}
              {view === "entities" && community ? (
                <button type="button" onClick={() => setCommunity(null)} className="unit-tag min-h-9">
                  Đang xem một chủ đề <X size={15} />
                </button>
              ) : null}
              {view === "document" ? (
                <select
                  aria-label="Chọn văn bản"
                  value={documentId ?? ""}
                  onChange={(e) => setDocumentId(e.target.value || null)}
                  className="field py-1.5 text-sm sm:w-96"
                >
                  <option value="">Chọn văn bản…</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          <p className="mb-5 mt-3 max-w-[80ch] text-sm text-(--text-secondary)">{current.hint}</p>
          {error ? (
            <p role="alert" className="mb-5 border-2 border-(--danger) bg-(--danger-light) px-4 py-3">
              {error}
            </p>
          ) : null}

          <div className={view === "communities" && communities.length ? "grid gap-x-8 gap-y-6 xl:grid-cols-[minmax(0,1fr)_19rem]" : ""}>
            <div className="min-w-0">
              {data ? (
                <ForceGraph
                  nodes={nodes}
                  edges={data.edges}
                  kinds={kinds}
                  height={600}
                  arrows={view === "entities" || view === "document"}
                  selectedNodeId={selected?.node?.id ?? null}
                  selectedEdgeId={selected?.edge?.id ?? null}
                  onNodeClick={onNode}
                  onEdgeClick={(edge) => setSelected({ edge })}
                  onBackgroundClick={() => setSelected(null)}
                  emptyText={
                    view === "document" && !documentId
                      ? "Chọn một văn bản ở trên để xem."
                      : view === "communities"
                        ? "Chưa có chủ đề nào. Quản trị viên bấm “Gom lại chủ đề” để tạo."
                        : "Không có gì để hiển thị."
                  }
                />
              ) : (
                <div className="skeleton h-[600px]" />
              )}
            </div>
            {view === "communities" && communities.length ? (
              <nav aria-label="Danh sách chủ đề" className="min-w-0">
                <h2 className="border-b border-(--text) pb-1.5 text-sm font-semibold">{communities.length} chủ đề</h2>
                <ul className="max-h-[570px] overflow-y-auto">
                  {[...communities]
                    .sort((a, b) => b.size - a.size)
                    .map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          aria-pressed={selectedCommunity?.id === c.id}
                          onClick={() => setSelected({ node: data?.nodes.find((n) => n.id === c.id) })}
                          className={`flex w-full gap-3 border-b border-(--border) px-1.5 py-2 text-left text-sm hover:bg-(--hover-bg) ${
                            selectedCommunity?.id === c.id ? "bg-(--accent-light) font-semibold" : ""
                          }`}
                        >
                          <span className="min-w-0 flex-1">{c.title}</span>
                          <span className="tabular-nums text-(--text-tertiary)" title={`${c.size} khái niệm`}>
                            {c.size}
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              </nav>
            ) : null}
          </div>

          {selectedCommunity ? (
            <section className="mt-8 border-t-2 border-(--text) pt-4" aria-label="Báo cáo chủ đề">
              <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
                <div className="max-w-[70ch]">
                  <h2 className="text-xl font-semibold">{selectedCommunity.title}</h2>
                  <p className="mt-0.5 text-sm text-(--text-secondary)">
                    {selectedCommunity.size} khái niệm, mức quan trọng {selectedCommunity.rating}/10
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCommunity(selectedCommunity.id);
                    setView("entities");
                  }}
                  className="btn-ghost"
                >
                  Xem các khái niệm
                </button>
              </div>
              {selectedCommunity.summary ? <p className="mt-3 max-w-[75ch]">{selectedCommunity.summary}</p> : null}
              <ol className="mt-4">
                {selectedCommunity.findings.map((f, i) => (
                  <li key={i} className="grid gap-x-8 gap-y-2 border-t border-(--border) py-3.5 lg:grid-cols-[minmax(0,1fr)_20rem]">
                    <div>
                      <p className="font-semibold">{f.summary}</p>
                      {f.explanation ? <p className="mt-1 max-w-[75ch] text-(--text-secondary)">{f.explanation}</p> : null}
                    </div>
                    <div className="flex flex-col items-start gap-1.5">
                      {f.sourceIds.map((s, j) => (
                        <button
                          key={j}
                          type="button"
                          onClick={() => openFinding(selectedCommunity, f, j)}
                          title="Mở chỗ được dẫn"
                          className="text-left text-sm hover:text-(--accent) hover:underline"
                        >
                          <DocTitle title={titleOf(s)} departmentId={documents.find((d) => d.id === s)?.departmentId} />
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          ) : selected?.node || selected?.edge ? (
            <section className="mt-6 border-t-2 border-(--text) pt-4" aria-label="Chi tiết">
              <h2 className="text-lg font-semibold">
                {(selected.node?.label ?? (selected.edge && `${nameOf(selected.edge.source)} – ${nameOf(selected.edge.target)}`))?.replace("\n", " – ")}
              </h2>
              <p className="mt-1 max-w-[75ch] whitespace-pre-line text-(--text-secondary)">{selected.node?.title ?? selected.edge?.title}</p>
              {view === "documents" && selected.node?.sourceId ? (
                <button
                  type="button"
                  onClick={() => {
                    setDocumentId(selected.node!.sourceId!);
                    setView("document");
                  }}
                  className="btn-ghost mt-3"
                >
                  Xem đồ thị trong văn bản này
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
          departmentOf={(id) => documents.find((d) => d.id === id)?.departmentId}
          onSelectRef={(ref) => setPanel((p) => (p ? { ...p, active: ref } : p))}
          onClose={() => setPanel(null)}
          markText={() => "Chỗ được dẫn"}
          markedFilterLabel="Chỉ mục được dẫn"
        />
      ) : null}
    </div>
  );
}
