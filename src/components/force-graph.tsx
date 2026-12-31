"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";

export type ForceNode = {
  id: string;
  /** Its name; what follows a line break is printed bold on a line of its own (the version of a document). */
  label: string;
  kind: string;
  /** Relative importance: a point grows with it. */
  weight?: number;
  /** Red ring (an unresolved conflict). */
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
  /** Stroke width multiplier. */
  weight?: number;
  title?: string;
};

/** `file`: drawn as the spine of a box file, for documents. */
export type NodeKind = { label: string; color: string; shape?: "file" };

const TONES: Record<EdgeTone, string> = {
  default: "var(--field-line)",
  danger: "var(--danger)",
  warning: "var(--warning)",
  success: "var(--success)",
  muted: "color-mix(in srgb, var(--field-line) 45%, var(--bg))",
};

type Point = { x: number; y: number; vx: number; vy: number; fixed: boolean };
type View = { x: number; y: number; k: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Label = { id: string; x: number; y: number; lines: string[]; bold: boolean };

/* ---------------- Layout ---------------- */

/** Where a point starts, from its id, so that the same graph always looks the same. */
function startOf(id: string, i: number): Point {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) | 0;
  const angle = ((hash >>> 0) % 360) * (Math.PI / 180) + i;
  const distance = 60 + ((hash >>> 8) % 140);
  return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, vx: 0, vy: 0, fixed: false };
}

/** One step of the layout: points push each other away, links pull, everything drifts to the middle. */
function step(points: Map<string, Point>, links: ForceEdge[], radius: Map<string, number>, aspect: number, heat: number) {
  const list = [...points];
  for (let i = 0; i < list.length; i++) {
    const [idA, a] = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const [idB, b] = list[j];
      const dx = b.x - a.x || 0.1;
      const dy = b.y - a.y || 0.1;
      const distance = Math.hypot(dx, dy);
      let push = distance < 420 ? (1300 * heat) / distance / distance : 0;
      const room = radius.get(idA)! + radius.get(idB)! + 52;
      if (distance < room) push += ((room - distance) / distance) * 0.5;
      a.vx -= dx * push;
      a.vy -= dy * push;
      b.vx += dx * push;
      b.vy += dy * push;
    }
  }
  for (const { source, target } of links) {
    const a = points.get(source)!;
    const b = points.get(target)!;
    if (a === b) continue;
    const distance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const pull = ((distance - radius.get(source)! - radius.get(target)! - 95) / distance) * 0.06 * heat;
    a.vx += (b.x - a.x) * pull;
    a.vy += (b.y - a.y) * pull;
    b.vx -= (b.x - a.x) * pull;
    b.vy -= (b.y - a.y) * pull;
  }
  for (const p of points.values()) {
    if (p.fixed) {
      p.vx = p.vy = 0;
      continue;
    }
    // Drawn in the shape of its frame: wide on a desk, high on a phone.
    p.vx = (p.vx - p.x * 0.02 * Math.max(1, 1 / aspect) * heat) * 0.6;
    p.vy = (p.vy - p.y * 0.02 * Math.max(1, aspect) * heat) * 0.6;
    p.x += Math.max(-30, Math.min(30, p.vx));
    p.y += Math.max(-30, Math.min(30, p.vy));
  }
}

/* ---------------- Labels ---------------- */

const LINE = 15;

/** A text in lines of much the same length, 23 characters at most; "…" at the end if it needs more than `most`. */
function wrap(text: string, most: number) {
  const split = (width: number) => {
    const lines = [""];
    for (const word of text.split(/\s+/)) {
      const line = lines[lines.length - 1];
      if (line && line.length + word.length >= width) lines.push(word);
      else lines[lines.length - 1] = line ? `${line} ${word}` : word;
    }
    return lines;
  };
  let lines = split(23);
  for (let width = 22; width > 7; width--) {
    const narrower = split(width);
    if (narrower.length > lines.length) break;
    lines = narrower;
  }
  return lines.length > most ? [...lines.slice(0, most - 1), `${lines[most - 1]}…`] : lines;
}

const meets = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

export function ForceGraph({
  nodes,
  edges,
  kinds,
  height = 520,
  arrows = false,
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
  /** The links have a direction. */
  arrows?: boolean;
  selectedNodeId?: string | null;
  selectedEdgeId?: string | null;
  onNodeClick?: (node: ForceNode) => void;
  onEdgeClick?: (edge: ForceEdge) => void;
  onBackgroundClick?: () => void;
  emptyText?: string;
}) {
  const [hiddenKinds, setHiddenKinds] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [, redraw] = useState(0);

  const shown = useMemo(() => nodes.filter((n) => !hiddenKinds.has(n.kind)), [nodes, hiddenKinds]);
  const links = useMemo(() => {
    const ids = new Set(shown.map((n) => n.id));
    return edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  }, [edges, shown]);
  const radius = useMemo(() => {
    const most = Math.max(1, ...shown.map((n) => n.weight ?? 1));
    return new Map(shown.map((n) => [n.id, 9 + 14 * Math.sqrt(Math.max(0, n.weight ?? 1) / most)]));
  }, [shown]);

  const frameRef = useRef<HTMLDivElement>(null);
  const points = useRef(new Map<string, Point>());
  const heat = useRef(0);
  const animation = useRef<number | null>(null);
  /** The user has moved the drawing: leave it where it is. */
  const moved = useRef(false);

  const aspect = useCallback(() => Math.min(2.4, (frameRef.current?.clientWidth || height) / height), [height]);

  const fit = useCallback(() => {
    const all = [...points.current.values()];
    const width = frameRef.current?.clientWidth || 800;
    if (!all.length) return;
    const [left, right] = [Math.min(...all.map((p) => p.x)), Math.max(...all.map((p) => p.x))];
    const [top, bottom] = [Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y))];
    // Room for the names at the edges.
    const k = Math.min(1.7, (width - 170) / Math.max(1, right - left), (height - 130) / Math.max(1, bottom - top));
    setView({ k, x: width / 2 - ((left + right) / 2) * k, y: (height - 30) / 2 - ((top + bottom) / 2) * k });
  }, [height]);

  // A new graph is laid out at once; points that were there before stay near their place.
  useEffect(() => {
    const before = points.current;
    points.current = new Map(shown.map((n, i) => [n.id, before.get(n.id) ?? startOf(n.id, i)]));
    for (let warmth = 1; warmth > 0.02; warmth *= 0.975) step(points.current, links, radius, aspect(), warmth);
    moved.current = false;
    fit();
    return () => {
      if (animation.current) cancelAnimationFrame(animation.current);
      animation.current = null;
    };
  }, [shown, links, radius, aspect, fit]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const resized = new ResizeObserver(() => {
      if (!moved.current) fit();
    });
    resized.observe(frame);
    // React listens to the wheel passively; without this Ctrl + wheel zooms the whole page.
    const stop = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) event.preventDefault();
    };
    frame.addEventListener("wheel", stop, { passive: false });
    return () => {
      resized.disconnect();
      frame.removeEventListener("wheel", stop);
    };
  }, [fit]);

  /** After a point was dragged, the others make room for it. */
  function makeRoom() {
    heat.current = 0.3;
    if (animation.current) return;
    const tick = () => {
      heat.current *= 0.975;
      step(points.current, links, radius, aspect(), heat.current);
      redraw((n) => n + 1);
      animation.current = heat.current > 0.02 ? requestAnimationFrame(tick) : null;
    };
    animation.current = requestAnimationFrame(tick);
  }

  /* ---------------- Pointer: drag a point or the paper, click ---------------- */

  const drag = useRef<{ id?: string; startX: number; startY: number; view: View; moved: boolean } | null>(null);
  function onPointerDown(event: ReactPointerEvent, id?: string) {
    event.stopPropagation();
    (event.target as Element).setPointerCapture?.(event.pointerId);
    drag.current = { id, startX: event.clientX, startY: event.clientY, view, moved: false };
    const point = id && points.current.get(id);
    if (point) point.fixed = true;
  }
  function onPointerMove(event: ReactPointerEvent) {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = moved.current = true;
    const point = d.id && points.current.get(d.id);
    if (point) {
      const frame = frameRef.current!.getBoundingClientRect();
      point.x = (event.clientX - frame.left - view.x) / view.k;
      point.y = (event.clientY - frame.top - view.y) / view.k;
      redraw((n) => n + 1);
    } else setView({ ...d.view, x: d.view.x + dx, y: d.view.y + dy });
  }
  function onPointerUp() {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const point = d.id && points.current.get(d.id);
    if (point) point.fixed = false;
    if (d.moved) {
      if (point) makeRoom();
    } else if (d.id) {
      const node = shown.find((n) => n.id === d.id);
      if (node) onNodeClick?.(node);
    } else onBackgroundClick?.();
  }
  const zoom = (factor: number, x = (frameRef.current?.clientWidth ?? 0) / 2, y = height / 2) => {
    moved.current = true;
    setView((v) => {
      const k = Math.min(5, Math.max(0.2, v.k * factor));
      return { k, x: x - ((x - v.x) / v.k) * k, y: y - ((y - v.y) / v.k) * k };
    });
  };

  /* ---------------- Drawing ---------------- */

  const place = (id: string) => {
    const p = points.current.get(id);
    return p && { x: p.x * view.k + view.x, y: p.y * view.k + view.y };
  };
  /** Points get smaller where the drawing is, so that they stay apart, but not larger. */
  const sizeOf = (id: string) => radius.get(id)! * Math.max(0.5, Math.min(1, view.k * 1.15));
  const focus = hover ?? selectedNodeId ?? null;
  const near = useMemo(
    () =>
      focus && links.some((e) => e.source === focus || e.target === focus)
        ? new Set([focus, ...links.flatMap((e) => (e.source === focus ? [e.target] : e.target === focus ? [e.source] : []))])
        : null,
    [focus, links],
  );

  // Links between the same two points are bent apart.
  const bends = useMemo(() => {
    const pairs = new Map<string, string[]>();
    for (const e of links) {
      const pair = [e.source, e.target].sort().join("|");
      pairs.set(pair, [...(pairs.get(pair) ?? []), e.id]);
    }
    return new Map([...pairs.values()].flatMap((ids) => ids.map((id, i) => [id, (i - (ids.length - 1) / 2) * 34] as const)));
  }, [links]);

  const curves = links.flatMap((edge) => {
    const a = place(edge.source);
    const b = place(edge.target);
    if (!a || !b) return [];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const bend = (bends.get(edge.id) ?? 0) * (edge.source < edge.target ? 1 : -1);
    const middle = { x: (a.x + b.x) / 2 - ((b.y - a.y) / length) * bend, y: (a.y + b.y) / 2 + ((b.x - a.x) / length) * bend };
    // From rim to rim, aimed at the middle of the curve.
    const rim = (p: { x: number; y: number }, gap: number) => {
      const angle = Math.atan2(middle.y - p.y, middle.x - p.x);
      return { x: p.x + Math.cos(angle) * gap, y: p.y + Math.sin(angle) * gap };
    };
    const from = rim(a, sizeOf(edge.source));
    const to = rim(b, sizeOf(edge.target) + 2);
    return [
      {
        edge,
        path: `M${from.x} ${from.y} Q${middle.x} ${middle.y} ${to.x} ${to.y}`,
        x: (from.x + 2 * middle.x + to.x) / 4,
        y: (from.y + 2 * middle.y + to.y) / 4,
      },
    ];
  });

  // Names go where they cover nothing and are not cut off, the important ones first; the rest appear when pointed at.
  const width = frameRef.current?.clientWidth ?? 0;
  const circles: Box[] = shown.flatMap((n) => {
    const p = place(n.id);
    const r = sizeOf(n.id);
    return p ? [{ left: p.x - r, right: p.x + r, top: p.y - r, bottom: p.y + r }] : [];
  });
  const written: Box[] = [];
  /** `over`: what the name may cover if it must: points, or anything. */
  function write(id: string, lines: string[], spots: Array<{ x: number; y: number }>, bold: boolean, over?: "points" | "all"): Label[] {
    const half = Math.max(...lines.map((line) => line.length)) * 3.4;
    const boxes = spots.map(({ x, y }) => ({ left: x - half, right: x + half, top: y, bottom: y + lines.length * LINE }));
    const inside = (box: Box) => box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height;
    const covers = boxes.map((box) => {
      const [points, names] = [circles, written].map((others) => others.filter((other) => meets(other, box)).length);
      return inside(box) ? points + 100 * names : 1000;
    });
    const least = Math.min(...covers);
    if (least >= (over === "all" ? Infinity : over === "points" ? 100 : 1)) return [];
    const i = covers.indexOf(least);
    written.push(boxes[i]);
    return [{ id, ...spots[i], lines, bold }];
  }
  const nodeLabels = [...shown]
    .sort((a, b) => Number(near?.has(b.id) ?? b.id === focus) - Number(near?.has(a.id) ?? a.id === focus) || (b.weight ?? 1) - (a.weight ?? 1))
    .flatMap((n, rank) => {
      const p = place(n.id);
      if (!p) return [];
      const [name, version] = n.label.split("\n");
      const lines = version ? [...wrap(name, 2), version] : wrap(name, 3);
      const r = sizeOf(n.id);
      const wide = Math.max(...lines.map((line) => line.length)) * 3.4 + r + 6;
      const level = p.y - (lines.length * LINE) / 2;
      return write(
        n.id,
        lines,
        [{ x: p.x, y: p.y + r + 3 }, { x: p.x, y: p.y - r - 5 - lines.length * LINE }, { x: p.x + wide, y: level }, { x: p.x - wide, y: level }],
        Boolean(version),
        n.id === focus ? "all" : rank < 3 ? "points" : undefined,
      );
    });
  const edgeLabels = curves.flatMap(({ edge, x, y }) => {
    const pointed = edge.id === selectedEdgeId || edge.source === focus || edge.target === focus;
    if (!edge.label || (!pointed && (near || (edge.tone ?? "muted") === "muted"))) return [];
    return write(edge.id, wrap(edge.label, 2), [{ x, y: y - LINE / 2 }], false, edge.id === selectedEdgeId ? "all" : undefined).map((label) => ({ ...label, tone: edge.tone }));
  });
  const text = ({ id, x, y, lines, bold }: Label, fill: string, dim: boolean) => (
    <text
      key={id}
      textAnchor="middle"
      fontSize={12.5}
      fill={fill}
      opacity={dim ? 0.3 : 1}
      paintOrder="stroke"
      stroke="var(--bg)"
      strokeWidth={4}
      strokeLinejoin="round"
      className="pointer-events-none"
    >
      {lines.map((line, i) => (
        <tspan key={i} x={x} y={y + i * LINE + 11.5} fontWeight={bold && i === lines.length - 1 ? 700 : 500}>
          {line}
        </tspan>
      ))}
    </text>
  );

  const present = Object.entries(kinds).flatMap(([kind, look]) => {
    const count = nodes.filter((n) => n.kind === kind).length;
    return count ? [{ kind, look, count }] : [];
  });

  return (
    <div>
      {present.length > 1 ? (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {present.map(({ kind, look, count }) => (
            <button
              key={kind}
              type="button"
              aria-pressed={!hiddenKinds.has(kind)}
              onClick={() =>
                setHiddenKinds((before) => {
                  const next = new Set(before);
                  if (!next.delete(kind)) next.add(kind);
                  return next;
                })
              }
              title={hiddenKinds.has(kind) ? "Hiện lại" : "Ẩn khỏi đồ thị"}
              className={`legend-item ${hiddenKinds.has(kind) ? "line-through opacity-55" : ""}`}
            >
              <span aria-hidden className={look.shape === "file" ? "h-3.5 w-2.5 rounded-xs" : "h-3 w-3 rounded-full"} style={{ background: look.color }} />
              {look.label} <span className="tabular-nums text-(--text-tertiary)">{count}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div ref={frameRef} className="relative overflow-hidden border border-(--border) bg-(--bg)" style={{ height }}>
        {shown.length === 0 ? (
          <p className="flex h-full items-center justify-center px-6 text-center text-(--text-secondary)">{emptyText}</p>
        ) : (
          <>
            <svg
              width="100%"
              height={height}
              className="block cursor-grab touch-pan-y select-none active:cursor-grabbing"
              onPointerDown={(e) => onPointerDown(e)}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              // A finger that moves up or down scrolls the page instead.
              onPointerCancel={() => {
                const point = drag.current?.id && points.current.get(drag.current.id);
                if (point) point.fixed = false;
                drag.current = null;
              }}
              onPointerLeave={() => setHover(null)}
              onWheel={(e) => {
                // The wheel alone scrolls the page.
                if (!e.ctrlKey && !e.metaKey) return;
                const frame = frameRef.current!.getBoundingClientRect();
                zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - frame.left, e.clientY - frame.top);
              }}
              role="img"
              aria-label="Đồ thị quan hệ"
            >
              {arrows ? (
                <defs>
                  {(Object.keys(TONES) as EdgeTone[]).map((tone) => (
                    <marker key={tone} id={`arrow-${tone}`} viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto">
                      <path d="M0 1L10 5L0 9z" fill={TONES[tone]} />
                    </marker>
                  ))}
                </defs>
              ) : null}
              {curves.map(({ edge, path }) => {
                const tone = edge.tone ?? "default";
                const pointed = edge.id === selectedEdgeId || (near && (edge.source === focus || edge.target === focus));
                return (
                  <g
                    key={edge.id}
                    opacity={near && !pointed ? 0.15 : 1}
                    className={onEdgeClick ? "cursor-pointer" : ""}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => {
                      if (drag.current) return;
                      e.stopPropagation();
                      onEdgeClick?.(edge);
                    }}
                  >
                    {edge.title ? <title>{edge.title}</title> : null}
                    <path d={path} fill="none" stroke="transparent" strokeWidth={14} />
                    <path
                      d={path}
                      fill="none"
                      stroke={TONES[tone]}
                      strokeWidth={(pointed ? 2.2 : 1.3) * (edge.weight ?? 1)}
                      strokeDasharray={edge.dashed ? "6 4" : undefined}
                      markerEnd={arrows ? `url(#arrow-${tone})` : undefined}
                    />
                  </g>
                );
              })}
              {shown.map((node) => {
                const p = place(node.id);
                if (!p) return null;
                const r = sizeOf(node.id);
                const { color, shape } = kinds[node.kind] ?? { color: "var(--file-0)" };
                const [w, h] = [r * 1.4, r * 2];
                return (
                  <g
                    key={node.id}
                    transform={`translate(${p.x} ${p.y})`}
                    opacity={near && !near.has(node.id) ? 0.25 : 1}
                    className="cursor-pointer"
                    onPointerDown={(e) => onPointerDown(e, node.id)}
                    onPointerEnter={() => setHover(node.id)}
                    onPointerLeave={() => setHover(null)}
                  >
                    <title>{node.title ?? node.label}</title>
                    {selectedNodeId === node.id || node.alert ? (
                      <circle
                        r={r + 5}
                        fill="var(--bg)"
                        stroke={selectedNodeId === node.id ? "var(--accent)" : "var(--danger)"}
                        strokeWidth={selectedNodeId === node.id ? 3.5 : 2}
                      />
                    ) : null}
                    {shape === "file" ? (
                      <>
                        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={1.5} fill={color} />
                        <rect x={-w / 2 + w * 0.18} y={-h / 2 + h * 0.14} width={w * 0.64} height={h * 0.3} fill="#fff" />
                        <circle cy={h * 0.27} r={w * 0.15} fill="rgb(0 0 0 / 0.5)" stroke="#d5d9df" strokeWidth={1.2} />
                      </>
                    ) : (
                      <circle r={r} fill={color} />
                    )}
                  </g>
                );
              })}
              {edgeLabels.map((label) =>
                text(label, label.tone && label.tone !== "default" && label.tone !== "muted" ? TONES[label.tone] : "var(--text-secondary)", false),
              )}
              {nodeLabels.map((label) => text(label, "var(--text)", Boolean(near && !near.has(label.id))))}
            </svg>
            <div className="absolute right-3 top-3 flex flex-col overflow-hidden rounded-lg border border-(--field-line) bg-(--surface-elevated)">
              <button type="button" onClick={() => zoom(1.25)} className="p-2 hover:bg-(--hover-bg)" title="Phóng to">
                <Plus size={17} />
              </button>
              <button type="button" onClick={() => zoom(0.8)} className="border-y border-(--border) p-2 hover:bg-(--hover-bg)" title="Thu nhỏ">
                <Minus size={17} />
              </button>
              <button
                type="button"
                onClick={() => {
                  moved.current = false;
                  fit();
                }}
                className="p-2 hover:bg-(--hover-bg)"
                title="Xem toàn bộ"
              >
                <Maximize2 size={16} />
              </button>
            </div>
          </>
        )}
      </div>
      {shown.length ? (
        <p className="mt-1.5 text-xs text-(--text-tertiary)">
          Chỉ vào một điểm để xem các liên kết của nó. Kéo để di chuyển<span className="hidden md:inline">, giữ Ctrl và cuộn để phóng to</span>.
        </p>
      ) : null}
    </div>
  );
}
