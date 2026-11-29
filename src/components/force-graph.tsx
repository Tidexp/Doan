"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";

/**
 * Interactive node-link graph in the style of the Neo4j Browser: round nodes
 * with their caption inside, relationship labels along the edges, arrows,
 * a live force simulation, drag / zoom / pan, legend chips per node kind.
 */

export type ForceNode = {
  id: string;
  label: string;
  kind: string;
  /** Relative importance: radius grows with it. */
  weight?: number;
  /** Red ring (e.g. an unresolved conflict). */
  alert?: boolean;
  /** Tooltip. */
  title?: string;
};

export type EdgeTone = "default" | "danger" | "warning" | "success" | "muted";

export type ForceEdge = {
  id: string;
  source: string;
  target: string;
  label?: string;
  tone?: EdgeTone;
  dashed?: boolean;
  /** Stroke width multiplier (edge weight). */
  weight?: number;
  title?: string;
};

export type NodeKind = { label: string; color: string; text?: string };

/** Neo4j Browser's default label palette. */
export const NEO_COLORS = {
  orange: "#F79767",
  blue: "#57C7E3",
  green: "#8DCC93",
  purple: "#C990C0",
  beige: "#D9C8AE",
  red: "#F16667",
  yellow: "#FFC454",
  steel: "#4C8EDA",
};

const EDGE_COLORS: Record<EdgeTone, string> = {
  default: "#A5ABB6",
  danger: "#E0533F",
  warning: "#D9A21B",
  success: "#4C9A5E",
  muted: "#C3C8D0",
};

type Sim = { x: number; y: number; vx: number; vy: number; fixed: boolean };
type View = { x: number; y: number; k: number };

function radiusOf(node: ForceNode, maxWeight: number) {
  const w = Math.max(0, node.weight ?? 1);
  return 22 + 14 * Math.sqrt(w / Math.max(1, maxWeight));
}

/** Deterministic start position from the id, so the picture is stable. */
function seedPosition(id: string, i: number) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  const angle = ((h >>> 0) % 360) * (Math.PI / 180) + i;
  const dist = 60 + ((h >>> 8) % 140);
  return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist };
}

/** Caption inside a circle: up to two lines, ellipsis on overflow. */
function captionLines(text: string, r: number) {
  const perLine = Math.max(4, Math.floor((2 * r - 8) / 5.8));
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= perLine) line = next;
    else {
      if (line) lines.push(line);
      line = word;
    }
    if (lines.length === 2) break;
  }
  if (lines.length < 2 && line) lines.push(line);
  const used = lines.join(" ").length;
  const shown = lines.slice(0, 2).map((l) => (l.length > perLine ? `${l.slice(0, perLine - 1)}…` : l));
  if (used < text.length && shown.length) {
    const last = shown[shown.length - 1];
    shown[shown.length - 1] = last.endsWith("…") ? last : `${last.slice(0, Math.max(1, perLine - 1))}…`;
  }
  return shown;
}

export function ForceGraph({
  nodes,
  edges,
  kinds,
  height = 520,
  selectedNodeId,
  selectedEdgeId,
  onNodeClick,
  onEdgeClick,
  onBackgroundClick,
  emptyText = "Không có dữ liệu để hiển thị.",
}: {
  nodes: ForceNode[];
  edges: ForceEdge[];
  kinds: Record<string, NodeKind>;
  height?: number;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  onNodeClick?: (node: ForceNode) => void;
  onEdgeClick?: (edge: ForceEdge) => void;
  onBackgroundClick?: () => void;
  emptyText?: string;
}) {
  const [hiddenKinds, setHiddenKinds] = useState<Set<string>>(new Set());
  const visibleNodes = useMemo(() => nodes.filter((n) => !hiddenKinds.has(n.kind)), [nodes, hiddenKinds]);
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const visibleEdges = useMemo(
    () => edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target)),
    [edges, visibleIds],
  );
  const maxWeight = Math.max(1, ...visibleNodes.map((n) => n.weight ?? 1));

  const sim = useRef(new Map<string, Sim>());
  const alpha = useRef(1);
  const frame = useRef<number | null>(null);
  const stepRef = useRef<(() => void) | null>(null);
  const fitted = useRef(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const [, setTick] = useState(0);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<string | null>(null);

  // Track the container width (the SVG fills it).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width || 800));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const pts = visibleNodes.map((n) => ({ p: sim.current.get(n.id), r: radiusOf(n, maxWeight) })).filter((x) => x.p);
    if (!pts.length) return;
    const minX = Math.min(...pts.map(({ p, r }) => p!.x - r));
    const maxX = Math.max(...pts.map(({ p, r }) => p!.x + r));
    const minY = Math.min(...pts.map(({ p, r }) => p!.y - r));
    const maxY = Math.max(...pts.map(({ p, r }) => p!.y + r));
    const pad = 40;
    const k = Math.min(2, (width - pad * 2) / Math.max(1, maxX - minX), (height - pad * 2) / Math.max(1, maxY - minY));
    setView({ k, x: width / 2 - ((minX + maxX) / 2) * k, y: height / 2 - ((minY + maxY) / 2) * k });
  }, [visibleNodes, maxWeight, width, height]);

  // (Re)start the simulation when the graph changes; keep known positions.
  useEffect(() => {
    const next = new Map<string, Sim>();
    visibleNodes.forEach((n, i) => {
      const old = sim.current.get(n.id);
      next.set(n.id, old ?? { ...seedPosition(n.id, i), vx: 0, vy: 0, fixed: false });
    });
    sim.current = next;
    alpha.current = 1;
    fitted.current = false;

    const radius = new Map(visibleNodes.map((n) => [n.id, radiusOf(n, maxWeight)]));
    const step = () => {
      const a = alpha.current;
      const list = [...sim.current.entries()];
      // Repulsion + collision.
      for (let i = 0; i < list.length; i++) {
        const [ida, pa] = list[i];
        for (let j = i + 1; j < list.length; j++) {
          const [idb, pb] = list[j];
          let dx = pb.x - pa.x;
          let dy = pb.y - pa.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = 0.1;
            dy = 0.1;
            d2 = 0.02;
          }
          const d = Math.sqrt(d2);
          // 1/d falloff (like d3 many-body) keeps clusters apart at long range.
          const f = d < 420 ? (-1100 * a) / d : 0; // limited range, as d3 distanceMax
          let fx = (dx / d) * f;
          let fy = (dy / d) * f;
          const minDist = (radius.get(ida) ?? 25) + (radius.get(idb) ?? 25) + 30;
          if (d < minDist) {
            const push = ((minDist - d) / d) * 0.5;
            fx -= dx * push;
            fy -= dy * push;
          }
          pa.vx += fx;
          pa.vy += fy;
          pb.vx -= fx;
          pb.vy -= fy;
        }
      }
      // Springs along edges: length leaves room for the edge label.
      for (const e of visibleEdges) {
        const pa = sim.current.get(e.source);
        const pb = sim.current.get(e.target);
        if (!pa || !pb || e.source === e.target) continue;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const rest = (radius.get(e.source) ?? 25) + (radius.get(e.target) ?? 25) + 60 + Math.min(130, (e.label?.length ?? 0) * 6);
        const f = ((d - rest) / d) * 0.06 * a;
        pa.vx += dx * f;
        pa.vy += dy * f;
        pb.vx -= dx * f;
        pb.vy -= dy * f;
      }
      for (const p of sim.current.values()) {
        p.vx -= p.x * 0.02 * a;
        p.vy -= p.y * 0.03 * a;
        if (p.fixed) {
          p.vx = 0;
          p.vy = 0;
          continue;
        }
        p.vx *= 0.6;
        p.vy *= 0.6;
        p.x += Math.max(-30, Math.min(30, p.vx));
        p.y += Math.max(-30, Math.min(30, p.vy));
      }
      alpha.current = a * 0.975;
      setTick((t) => t + 1);
      if (alpha.current > 0.02) frame.current = requestAnimationFrame(step);
      else {
        frame.current = null;
        if (!fitted.current) {
          fitted.current = true;
          fit();
        }
      }
    };
    stepRef.current = step;
    if (frame.current) cancelAnimationFrame(frame.current);
    // Settle most of the way off-screen first, then animate the rest.
    for (let i = 0; i < 120; i++) {
      const before = alpha.current;
      step();
      if (frame.current) cancelAnimationFrame(frame.current);
      if (before === alpha.current) break;
    }
    fitted.current = false;
    fit();
    frame.current = requestAnimationFrame(step);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
    // fit is intentionally not a dependency: it changes with every width tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleNodes, visibleEdges, maxWeight]);

  /** Wake the simulation (after a drag) so the other nodes make room. */
  const reheat = () => {
    alpha.current = Math.max(alpha.current, 0.3);
    fitted.current = true; // do not re-fit the view under the user's hand
    if (!frame.current && stepRef.current) frame.current = requestAnimationFrame(stepRef.current);
  };

  // ---- pointer interaction: drag node, pan background, click detection
  const drag = useRef<{ kind: "node" | "pan"; id?: string; sx: number; sy: number; moved: boolean; vx: number; vy: number } | null>(null);
  const toWorld = (clientX: number, clientY: number) => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k };
  };
  const onPointerDown = (event: ReactPointerEvent, id?: string) => {
    event.stopPropagation();
    (event.target as Element).setPointerCapture?.(event.pointerId);
    drag.current = { kind: id ? "node" : "pan", id, sx: event.clientX, sy: event.clientY, moved: false, vx: view.x, vy: view.y };
    if (id) {
      const p = sim.current.get(id);
      if (p) p.fixed = true;
    }
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (Math.abs(event.clientX - d.sx) + Math.abs(event.clientY - d.sy) > 3) d.moved = true;
    if (d.kind === "pan") {
      setView((v) => ({ ...v, x: d.vx + event.clientX - d.sx, y: d.vy + event.clientY - d.sy }));
    } else if (d.id) {
      const p = sim.current.get(d.id);
      if (!p) return;
      const w = toWorld(event.clientX, event.clientY);
      p.x = w.x;
      p.y = w.y;
      setTick((t) => t + 1);
    }
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "node" && d.id) {
      const p = sim.current.get(d.id);
      if (p) p.fixed = false;
      if (!d.moved) {
        const node = visibleNodes.find((n) => n.id === d.id);
        if (node) onNodeClick?.(node);
      } else reheat();
    } else if (!d.moved) onBackgroundClick?.();
  };
  const onWheel = (event: React.WheelEvent) => {
    // Plain wheel scrolls the page; Ctrl/⌘ + wheel (or pinch) zooms the graph.
    if (!event.ctrlKey && !event.metaKey) return;
    const rect = svgRef.current!.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    setView((v) => {
      const k = Math.min(4, Math.max(0.2, v.k * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
      return { k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k };
    });
  };
  // React's onWheel is passive; stop the browser's own page zoom on Ctrl + wheel.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const stop = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    el.addEventListener("wheel", stop, { passive: false });
    return () => el.removeEventListener("wheel", stop);
  }, []);
  const zoomBy = (factor: number) =>
    setView((v) => {
      const k = Math.min(4, Math.max(0.2, v.k * factor));
      return { k, x: width / 2 - ((width / 2 - v.x) / v.k) * k, y: height / 2 - ((height / 2 - v.y) / v.k) * k };
    });

  const focus = hover ?? selectedNodeId ?? null;
  const neighbours = useMemo(() => {
    if (!focus) return null;
    const set = new Set([focus]);
    for (const e of visibleEdges) {
      if (e.source === focus) set.add(e.target);
      if (e.target === focus) set.add(e.source);
    }
    return set;
  }, [focus, visibleEdges]);

  const kindCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of nodes) m.set(n.kind, (m.get(n.kind) ?? 0) + 1);
    return m;
  }, [nodes]);

  // Parallel edges between the same pair are bent apart.
  const pairIndex = useMemo(() => {
    const groups = new Map<string, string[]>();
    for (const e of visibleEdges) {
      const k = [e.source, e.target].sort().join("|");
      groups.set(k, [...(groups.get(k) ?? []), e.id]);
    }
    const out = new Map<string, { i: number; n: number }>();
    for (const ids of groups.values()) ids.forEach((id, i) => out.set(id, { i, n: ids.length }));
    return out;
  }, [visibleEdges]);

  return (
    <div className="relative overflow-hidden rounded-xl border border-(--line) bg-(--bg-elev)">
      {/* Legend chips, Neo4j style */}
      <div className="pointer-events-none absolute left-3 top-3 z-10 flex flex-wrap gap-1.5">
        {Object.entries(kinds)
          .filter(([k]) => kindCounts.has(k))
          .map(([k, kind]) => {
            const hidden = hiddenKinds.has(k);
            return (
              <button
                key={k}
                type="button"
                onClick={() =>
                  setHiddenKinds((s) => {
                    const next = new Set(s);
                    if (next.has(k)) next.delete(k);
                    else next.add(k);
                    return next;
                  })
                }
                title={hidden ? "Hiện loại nút này" : "Ẩn loại nút này"}
                className="pointer-events-auto rounded-full px-2.5 py-1 text-xs font-medium shadow-sm transition"
                style={{
                  background: hidden ? "transparent" : kind.color,
                  color: hidden ? "var(--muted)" : kind.text ?? "#fff",
                  border: `1.5px solid ${kind.color}`,
                }}
              >
                {kind.label} ({kindCounts.get(k)})
              </button>
            );
          })}
      </div>
      <div className="absolute right-3 top-3 z-10 flex flex-col overflow-hidden rounded-lg border border-(--line) bg-(--surface-elevated) shadow-sm">
        <button type="button" onClick={() => zoomBy(1.25)} className="p-1.5 text-(--muted) hover:bg-(--hover-bg)" title="Phóng to">
          <Plus size={15} />
        </button>
        <button type="button" onClick={() => zoomBy(0.8)} className="p-1.5 text-(--muted) hover:bg-(--hover-bg)" title="Thu nhỏ">
          <Minus size={15} />
        </button>
        <button type="button" onClick={fit} className="p-1.5 text-(--muted) hover:bg-(--hover-bg)" title="Vừa khung">
          <Maximize2 size={14} />
        </button>
      </div>

      {visibleNodes.length === 0 ? (
        <div className="flex items-center justify-center text-sm text-(--muted)" style={{ height }}>
          {emptyText}
        </div>
      ) : null}
      <svg
        ref={svgRef}
        width="100%"
        height={height}
        className={`block touch-none select-none ${visibleNodes.length === 0 ? "hidden" : ""} ${drag.current?.kind === "pan" ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerDown={(e) => onPointerDown(e)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onWheel={onWheel}
        role="img"
        aria-label="Đồ thị quan hệ"
      >
        <defs>
          {(Object.keys(EDGE_COLORS) as EdgeTone[]).map((tone) => (
            <marker
              key={tone}
              id={`fg-arrow-${tone}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0 0L10 5L0 10z" fill={EDGE_COLORS[tone]} />
            </marker>
          ))}
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {visibleEdges.map((e) => {
            const a = sim.current.get(e.source);
            const b = sim.current.get(e.target);
            if (!a || !b) return null;
            const ra = radiusOf(visibleNodes.find((n) => n.id === e.source)!, maxWeight);
            const rb = radiusOf(visibleNodes.find((n) => n.id === e.target)!, maxWeight);
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const d = Math.sqrt(dx * dx + dy * dy) || 1;
            const ux = dx / d;
            const uy = dy / d;
            // Bend parallel edges symmetrically.
            const { i, n } = pairIndex.get(e.id) ?? { i: 0, n: 1 };
            const sign = e.source < e.target ? 1 : -1;
            const bend = (i - (n - 1) / 2) * 34 * sign;
            const mx = (a.x + b.x) / 2 - uy * bend;
            const my = (a.y + b.y) / 2 + ux * bend;
            // Start/end on the circle borders, aimed at the control point.
            const sa = Math.atan2(my - a.y, mx - a.x);
            const ea = Math.atan2(my - b.y, mx - b.x);
            const x1 = a.x + Math.cos(sa) * ra;
            const y1 = a.y + Math.sin(sa) * ra;
            const x2 = b.x + Math.cos(ea) * (rb + 2);
            const y2 = b.y + Math.sin(ea) * (rb + 2);
            const tone = e.tone ?? "default";
            const dim = neighbours && !(neighbours.has(e.source) && neighbours.has(e.target));
            const active = selectedEdgeId === e.id;
            // Label at the curve's midpoint, never upside down.
            const lx = 0.25 * x1 + 0.5 * mx + 0.25 * x2;
            const ly = 0.25 * y1 + 0.5 * my + 0.25 * y2;
            let angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
            if (angle > 90) angle -= 180;
            if (angle < -90) angle += 180;
            const path = `M${x1} ${y1} Q${mx} ${my} ${x2} ${y2}`;
            return (
              <g
                key={e.id}
                opacity={dim ? 0.15 : 1}
                className="cursor-pointer"
                onPointerDown={(ev) => ev.stopPropagation()}
                onPointerUp={(ev) => {
                  ev.stopPropagation();
                  if (!drag.current) onEdgeClick?.(e);
                }}
              >
                {e.title ? <title>{e.title}</title> : null}
                <path d={path} fill="none" stroke="transparent" strokeWidth={14} />
                <path
                  d={path}
                  fill="none"
                  stroke={EDGE_COLORS[tone]}
                  strokeWidth={(active ? 2.5 : 1.4) * (e.weight ?? 1)}
                  strokeDasharray={e.dashed ? "6 4" : undefined}
                  markerEnd={`url(#fg-arrow-${tone})`}
                />
                {e.label ? (
                  <text
                    x={lx}
                    y={ly}
                    transform={`rotate(${angle} ${lx} ${ly})`}
                    dy={-3}
                    textAnchor="middle"
                    fontSize={9}
                    fontWeight={active ? 700 : 500}
                    fill={tone === "default" || tone === "muted" ? "var(--text-secondary)" : EDGE_COLORS[tone]}
                    paintOrder="stroke"
                    stroke="var(--bg-elev)"
                    strokeWidth={3}
                  >
                    {e.label.length > 26 ? `${e.label.slice(0, 25)}…` : e.label}
                  </text>
                ) : null}
              </g>
            );
          })}
          {visibleNodes.map((node) => {
            const p = sim.current.get(node.id);
            if (!p) return null;
            const r = radiusOf(node, maxWeight);
            const kind = kinds[node.kind] ?? { label: node.kind, color: NEO_COLORS.steel };
            const dim = neighbours && !neighbours.has(node.id);
            const active = selectedNodeId === node.id;
            const lines = captionLines(node.label, r);
            return (
              <g
                key={node.id}
                transform={`translate(${p.x} ${p.y})`}
                opacity={dim ? 0.25 : 1}
                className="cursor-pointer"
                onPointerDown={(ev) => onPointerDown(ev, node.id)}
                onPointerEnter={() => setHover(node.id)}
                onPointerLeave={() => setHover(null)}
              >
                <title>{node.title ?? node.label}</title>
                {active || node.alert ? (
                  <circle r={r + 5} fill="none" stroke={active ? "var(--accent)" : EDGE_COLORS.danger} strokeWidth={active ? 4 : 2.5} opacity={active ? 0.55 : 0.9} />
                ) : null}
                <circle r={r} fill={kind.color} stroke={`color-mix(in srgb, ${kind.color} 70%, black)`} strokeWidth={2} />
                {lines.map((line, i) => (
                  <text
                    key={i}
                    y={(i - (lines.length - 1) / 2) * 11 + 3.5}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={500}
                    fill={kind.text ?? "#ffffff"}
                  >
                    {line}
                  </text>
                ))}
              </g>
            );
          })}
        </g>
      </svg>
      <p className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-(--muted)">
        Kéo nút để di chuyển · Ctrl + cuộn để phóng to · kéo nền để di chuyển khung nhìn
      </p>
    </div>
  );
}
