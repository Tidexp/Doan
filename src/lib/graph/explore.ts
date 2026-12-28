/**
 * Data for the "Đồ thị tri thức" page: four views of the knowledge graph,
 * restricted to the documents the viewer may read.
 *
 *   communities  the hierarchical Leiden communities at one depth (topic map)
 *   entities     concept graph with relationship labels, coloured by community
 *   documents    document ↔ document links: shared concepts (IDF-weighted),
 *                conflicts and near-duplicates
 *   document     inside one document: articles (Điều), the entities they
 *                mention, relationships between them, stated facts
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import neo4j from "neo4j-driver";
import { db } from "@/lib/db";
import { departments, documentChunks, sources, type CommunityFinding } from "@/lib/db/schema";
import { hasNeo4j } from "@/lib/env";
import { withGraph } from "@/lib/graph/client";
import { listConflicts, listDuplicatePairs } from "@/lib/quality";

export type GNode = { id: string; label: string; kind: string; weight?: number; alert?: boolean; title?: string; sourceId?: string; chunkId?: string };
export type GEdge = {
  id: string;
  source: string;
  target: string;
  label?: string;
  tone?: "default" | "danger" | "warning" | "success" | "muted";
  dashed?: boolean;
  weight?: number;
  title?: string;
};
export type GraphView = { nodes: GNode[]; edges: GEdge[]; info?: Record<string, unknown> };

async function cypher<T = Record<string, unknown>>(query: string, params: Record<string, unknown> = {}): Promise<T[]> {
  if (!hasNeo4j()) return [];
  const result = await withGraph((neo) => neo.executeQuery(query, params));
  return result.records.map((r) => {
    const o = r.toObject() as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      const v = o[k] as { toNumber?: () => number };
      if (v && typeof v === "object" && typeof v.toNumber === "function") o[k] = v.toNumber();
    }
    return o as T;
  });
}

type CommunityRow = { id: string; level: number; parent_id: string | null; title: string; summary: string; rating: number; size: number; findings: CommunityFinding[]; source_ids: string[] };

async function communityRows() {
  // Below level 0 are drafts of an unfinished build.
  return (await db.execute(sql`SELECT id, level, parent_id, title, summary, rating, size, findings, source_ids FROM graph_communities WHERE level >= 0`)) as unknown as CommunityRow[];
}

/**
 * Findings are shown one by one, to those who can read all documents a finding
 * rests on; the title and summary (`complete`) only to those who can read every
 * document the report was written from, whether or not a finding cites it.
 */
function readableReport(report: CommunityRow, allowed: Set<string>) {
  const findings = report.findings.filter((f) => f.sourceIds.length && f.sourceIds.every((s) => allowed.has(s)));
  return {
    findings,
    complete: findings.length > 0 && findings.length === report.findings.length && report.source_ids.every((s) => allowed.has(s)),
  };
}

/** Name for a community the viewer can read only in part: the concepts from their own documents. */
const ownTitle = (labels: string[]) => `Chủ đề: ${labels.slice(0, 3).join(", ")}`;

/** The partition at a given depth: descend into children while they exist. */
function partitionAt(rows: CommunityRow[], depth: number) {
  const children = new Map<string, CommunityRow[]>();
  rows.forEach((r) => r.parent_id && children.set(r.parent_id, [...(children.get(r.parent_id) ?? []), r]));
  const out: CommunityRow[] = [];
  const walk = (r: CommunityRow) => {
    const kids = children.get(r.id) ?? [];
    if (r.level < depth && kids.length) kids.forEach(walk);
    else out.push(r);
  };
  rows.filter((r) => r.level === 0).forEach(walk);
  return out;
}

/**
 * Concept -> its community at the given depth (deepest membership not below it),
 * for concepts the viewer can see, with their label and mentions in readable documents.
 */
async function conceptCommunity(depth: number, allowed: string[]) {
  const rows = await cypher<{ key: string; label: string; mentions: number; id: string; level: number }>(
    `MATCH (k:Concept)-[m:IN_COMMUNITY]->(c:Community)
     WHERE m.level <= $depth
     MATCH (k)<-[:INSTANCE_OF]-(e:Entity) WHERE e.sourceId IN $allowed
     RETURN k.key AS key, coalesce(k.label, k.key) AS label, count(e) AS mentions, c.id AS id, m.level AS level`,
    { depth, allowed },
  );
  const best = new Map<string, { id: string; level: number; label: string; mentions: number }>();
  for (const r of rows) {
    const cur = best.get(r.key);
    if (!cur || r.level > cur.level) best.set(r.key, { id: r.id, level: r.level, label: r.label, mentions: r.mentions });
  }
  return best;
}

export async function communitiesView(allowed: string[], depth = 0): Promise<GraphView> {
  const allowedSet = new Set(allowed);
  const rows = partitionAt(await communityRows(), depth);
  const concepts = await conceptCommunity(depth, allowed);
  const readableConcepts = new Map<string, Array<{ label: string; mentions: number }>>();
  for (const c of concepts.values()) readableConcepts.set(c.id, [...(readableConcepts.get(c.id) ?? []), c]);
  // A community is shown if the viewer can read at least two of its concepts.
  // Nothing from an unreadable document reaches the page.
  const visible = rows
    .map((r) => {
      const { findings, complete } = readableReport(r, allowedSet);
      const own = (readableConcepts.get(r.id) ?? []).sort((a, b) => b.mentions - a.mentions);
      return {
        ...r,
        title: complete ? r.title : ownTitle(own.map((c) => c.label)),
        summary: complete ? r.summary : "",
        findings,
        size: complete ? r.size : own.length,
        readable: own.length,
      };
    })
    .filter((r) => r.findings.length > 0 || r.readable >= 2);
  const ids = new Set(visible.map((r) => r.id));
  const membership = new Map([...concepts].map(([k, v]) => [k, v.id]));
  const links = await cypher<{ a: string; b: string; n: number; semantic: number }>(
    `MATCH (ka:Concept)<-[:INSTANCE_OF]-(a:Entity)-[r:RELATES_TO]-(b:Entity)-[:INSTANCE_OF]->(kb:Concept)
     WHERE ka.key < kb.key AND a.sourceId IN $allowed AND b.sourceId IN $allowed
     RETURN ka.key AS a, kb.key AS b, count(r) AS n, sum(CASE WHEN r.predicate <> "co_occurs" THEN 1 ELSE 0 END) AS semantic`,
    { allowed },
  );
  const between = new Map<string, { n: number; semantic: number }>();
  for (const l of links) {
    const ca = membership.get(l.a);
    const cb = membership.get(l.b);
    if (!ca || !cb || ca === cb || !ids.has(ca) || !ids.has(cb)) continue;
    const k = ca < cb ? `${ca}|${cb}` : `${cb}|${ca}`;
    const cur = between.get(k) ?? { n: 0, semantic: 0 };
    cur.n += l.n;
    cur.semantic += l.semantic;
    between.set(k, cur);
  }
  const maxN = Math.max(1, ...[...between.values()].map((v) => v.n));
  return {
    nodes: visible.map((r) => ({
      id: r.id,
      label: r.title,
      kind: `level${Math.min(2, r.level)}`,
      weight: r.size,
      title: `${r.title} · ${r.size} khái niệm · mức quan trọng ${r.rating}/10`,
    })),
    edges: [...between]
      .filter(([, v]) => v.n >= 2)
      .map(([k, v]) => {
        const [a, b] = k.split("|");
        return {
          id: `cc|${k}`,
          source: a,
          target: b,
          label: v.semantic ? `${v.semantic} QUAN HỆ` : `${v.n} LIÊN KẾT`,
          tone: "default" as const,
          weight: 0.6 + (1.6 * v.n) / maxN,
          title: `${v.semantic} quan hệ ngữ nghĩa, ${v.n} liên kết giữa hai cộng đồng`,
        };
      }),
    info: {
      communities: visible.map((r) => ({ id: r.id, level: r.level, title: r.title, summary: r.summary, rating: r.rating, size: r.size, findings: r.findings })),
    },
  };
}

export async function entitiesView(allowed: string[], options: { community?: string; limit?: number } = {}): Promise<GraphView> {
  const limit = Math.min(150, options.limit ?? 70);
  const concepts = await cypher<{ key: string; label: string; type: string; mentions: number; docs: number; community: string | null; description: string | null }>(
    `MATCH (c:Concept)<-[:INSTANCE_OF]-(e:Entity)
     WHERE e.sourceId IN $allowed AND NOT coalesce(c.stop, false)
       ${options.community ? "AND EXISTS { MATCH (c)-[:IN_COMMUNITY]->(:Community {id: $community}) }" : ""}
     WITH c, count(e) AS mentions, count(DISTINCT e.sourceId) AS docs, head(collect(e.type)) AS type,
          head([d IN collect(e.description) WHERE d IS NOT NULL AND d <> ""]) AS description
     ORDER BY mentions DESC LIMIT $limit
     OPTIONAL MATCH (c)-[:IN_COMMUNITY {level: 0}]->(com:Community)
     RETURN c.key AS key, coalesce(c.label, c.key) AS label, type, mentions, docs,
            com.id AS community, description`,
    // A plain number is sent as a float, which LIMIT refuses.
    { allowed, limit: neo4j.int(limit), community: options.community ?? null },
  );
  const allowedSet = new Set(allowed);
  const reports = new Map((await communityRows()).map((r) => [r.id, r]));
  const titles: Record<string, string> = {};
  for (const { community: id } of concepts) {
    if (!id || titles[id]) continue;
    const report = reports.get(id);
    titles[id] =
      report && readableReport(report, allowedSet).complete
        ? report.title
        : ownTitle(concepts.filter((c) => c.community === id).map((c) => c.label));
  }
  const keys = concepts.map((c) => c.key);
  const relations = await cypher<{ a: string; b: string; predicate: string; n: number; strength: number }>(
    `MATCH (ca:Concept)<-[:INSTANCE_OF]-(a:Entity)-[r:RELATES_TO]->(b:Entity)-[:INSTANCE_OF]->(cb:Concept)
     WHERE ca.key IN $keys AND cb.key IN $keys AND ca <> cb AND r.predicate <> "co_occurs" AND a.sourceId IN $allowed
     WITH ca.key AS a, cb.key AS b, r.predicate AS predicate, count(*) AS n, avg(coalesce(r.strength, 5)) AS strength
     ORDER BY n DESC
     WITH a, b, collect({predicate: predicate, n: n, strength: strength})[0] AS top
     RETURN a, b, top.predicate AS predicate, top.n AS n, top.strength AS strength`,
    { keys, allowed },
  );
  return {
    nodes: concepts.map((c) => ({
      id: c.key,
      label: c.label,
      kind: c.community ?? "none",
      weight: c.mentions,
      title: `${c.label} (${c.type ?? "?"}) · ${c.mentions} lần nhắc trong ${c.docs} tài liệu${c.description ? `\n${c.description}` : ""}${c.community ? `\nCộng đồng: ${titles[c.community]}` : ""}`,
    })),
    edges: relations.map((r) => ({
      id: `rel|${r.a}|${r.b}`,
      source: r.a,
      target: r.b,
      label: r.predicate.toUpperCase(),
      weight: 0.7 + Math.min(1.5, (Number(r.strength) / 10) * Math.log2(1 + Number(r.n))),
      title: `${r.predicate} · ${r.n} lần · độ mạnh TB ${Number(r.strength).toFixed(1)}`,
    })),
    info: { communities: titles },
  };
}

export async function documentsView(allowed: string[]): Promise<GraphView> {
  const docs = await db
    .select({ id: sources.id, title: sources.title, departmentName: departments.name })
    .from(sources)
    .leftJoin(departments, eq(departments.id, sources.departmentId))
    .where(inArray(sources.id, allowed.length ? allowed : ["00000000-0000-0000-0000-000000000000"]));
  const n = docs.length;
  const shared = await cypher<{ label: string; docs: string[] }>(
    `MATCH (c:Concept)<-[:INSTANCE_OF]-(e:Entity)
     WHERE e.sourceId IN $allowed AND NOT coalesce(c.stop, false)
     WITH c, collect(DISTINCT e.sourceId) AS docs
     WHERE size(docs) >= 2
     RETURN coalesce(c.label, c.key) AS label, docs`,
    { allowed },
  );
  // Pair weight = sum of IDF of the concepts both documents mention.
  const pairs = new Map<string, { w: number; concepts: Array<{ label: string; idf: number }> }>();
  for (const c of shared) {
    if (c.docs.length > Math.max(3, n * 0.5)) continue;
    const idf = Math.log(n / c.docs.length);
    const ds = [...c.docs].sort();
    for (let i = 0; i < ds.length; i++) {
      for (let j = i + 1; j < ds.length; j++) {
        const k = `${ds[i]}|${ds[j]}`;
        const cur = pairs.get(k) ?? { w: 0, concepts: [] };
        cur.w += idf;
        cur.concepts.push({ label: c.label, idf });
        pairs.set(k, cur);
      }
    }
  }
  // Keep each document's strongest links so the picture stays readable.
  const perDoc = new Map<string, Array<[string, number]>>();
  for (const [k, v] of pairs) for (const d of k.split("|")) perDoc.set(d, [...(perDoc.get(d) ?? []), [k, v.w]]);
  const keep = new Set<string>();
  for (const list of perDoc.values()) list.sort((a, b) => b[1] - a[1]).slice(0, 3).forEach(([k]) => keep.add(k));
  const maxW = Math.max(1, ...[...keep].map((k) => pairs.get(k)!.w));

  const edges: GEdge[] = [...keep].map((k) => {
    const v = pairs.get(k)!;
    const [a, b] = k.split("|");
    const top = v.concepts.sort((x, y) => y.idf - x.idf).slice(0, 3).map((c) => c.label);
    return {
      id: `share|${k}`,
      source: a,
      target: b,
      label: top[0]?.toUpperCase(),
      tone: "default" as const,
      weight: 0.6 + (1.8 * v.w) / maxW,
      title: `Cùng nhắc: ${top.join(", ")}${v.concepts.length > 3 ? ` (+${v.concepts.length - 3})` : ""} · trọng số ${v.w.toFixed(1)}`,
    };
  });
  const allowedSet = new Set(allowed);
  const [conflicts, duplicates] = await Promise.all([listConflicts(allowed, 500), listDuplicatePairs(allowed, 500)]);
  const conflictPairs = new Map<string, { n: number; open: number; sample: string }>();
  for (const c of conflicts) {
    if (c.leftSourceId === c.rightSourceId || !allowedSet.has(c.leftSourceId) || !allowedSet.has(c.rightSourceId)) continue;
    const k = [c.leftSourceId, c.rightSourceId].sort().join("|");
    const cur = conflictPairs.get(k) ?? { n: 0, open: 0, sample: c.subject ?? "" };
    cur.n += 1;
    if (c.status === "open") cur.open += 1;
    conflictPairs.set(k, cur);
  }
  for (const [k, v] of conflictPairs) {
    const [a, b] = k.split("|");
    edges.push({ id: `conflict|${k}`, source: a, target: b, label: `MÂU THUẪN (${v.n})`, tone: v.open ? "danger" : "muted", title: `${v.n} mâu thuẫn, ví dụ: ${v.sample}` });
  }
  for (const d of duplicates) {
    if (!allowedSet.has(d.leftSourceId) || !allowedSet.has(d.rightSourceId)) continue;
    edges.push({ id: `dup|${d.key}`, source: d.leftSourceId, target: d.rightSourceId, label: `TRÙNG ${(d.similarity * 100).toFixed(0)}%`, tone: d.status === "open" ? "warning" : "muted", dashed: true });
  }
  const linked = new Set(edges.flatMap((e) => [e.source, e.target]));
  const degree = new Map<string, number>();
  edges.forEach((e) => [e.source, e.target].forEach((d) => degree.set(d, (degree.get(d) ?? 0) + 1)));
  return {
    nodes: docs
      .filter((d) => linked.has(d.id))
      .map((d) => ({ id: d.id, label: d.title, kind: d.departmentName ?? "Chưa gán phòng ban", weight: degree.get(d.id) ?? 1, title: d.title, sourceId: d.id })),
    edges,
  };
}

export async function documentView(sourceId: string): Promise<GraphView> {
  const [doc] = await db.select({ id: sources.id, title: sources.title }).from(sources).where(eq(sources.id, sourceId));
  if (!doc) return { nodes: [], edges: [] };
  const chunks = await db
    .select({ id: documentChunks.id, metadata: documentChunks.metadata })
    .from(documentChunks)
    .where(eq(documentChunks.sourceId, sourceId))
    .orderBy(asc(sql`(${documentChunks.metadata}->>'chunkIndex')::int`));
  const sectionOf = new Map<string, string>();
  const nodes = new Map<string, GNode>();
  const edges: GEdge[] = [];
  nodes.set(doc.id, { id: doc.id, label: doc.title, kind: "document", weight: 8, title: doc.title, sourceId: doc.id });
  for (const c of chunks) {
    const path = (c.metadata.headingPath ?? []).filter(Boolean);
    const heading = (path[path.length - 1] ?? c.metadata.heading ?? `Đoạn ${(c.metadata.chunkIndex ?? 0) + 1}`).replace(/^.*?›\s*/, "");
    const id = `sec|${heading}`;
    sectionOf.set(c.id, id);
    if (!nodes.has(id)) {
      nodes.set(id, { id, label: heading, kind: "section", weight: 3, title: path.join(" › ") || heading, sourceId: doc.id, chunkId: c.id });
      edges.push({ id: `has|${id}`, source: doc.id, target: id, label: "GỒM", tone: "muted" });
    }
  }
  const mentions = await cypher<{ chunkId: string; key: string; label: string; type: string; stop: boolean }>(
    `MATCH (e:Entity {sourceId: $sourceId})-[:INSTANCE_OF]->(c:Concept)
     RETURN e.chunkId AS chunkId, c.key AS key, coalesce(c.label, c.key) AS label, e.type AS type, coalesce(c.stop, false) AS stop`,
    { sourceId },
  );
  const count = new Map<string, number>();
  mentions.forEach((m) => count.set(m.key, (count.get(m.key) ?? 0) + 1));
  const top = new Set([...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k]) => k));
  const seenMention = new Set<string>();
  for (const m of mentions) {
    if (!top.has(m.key) || m.stop) continue;
    const id = `ent|${m.key}`;
    if (!nodes.has(id)) nodes.set(id, { id, label: m.label, kind: "entity", weight: count.get(m.key), title: `${m.label} (${m.type})` });
    const sec = sectionOf.get(m.chunkId);
    if (sec && !seenMention.has(`${sec}|${id}`)) {
      seenMention.add(`${sec}|${id}`);
      edges.push({ id: `men|${sec}|${id}`, source: sec, target: id, tone: "muted", title: "nhắc tới" });
    }
  }
  const relations = await cypher<{ a: string; b: string; predicate: string; description: string | null }>(
    `MATCH (a:Entity {sourceId: $sourceId})-[r:RELATES_TO]->(b:Entity {sourceId: $sourceId}),
           (a)-[:INSTANCE_OF]->(ca:Concept), (b)-[:INSTANCE_OF]->(cb:Concept)
     WHERE r.predicate <> "co_occurs" AND ca <> cb
     RETURN DISTINCT ca.key AS a, cb.key AS b, r.predicate AS predicate, r.description AS description`,
    { sourceId },
  );
  for (const r of relations) {
    const a = `ent|${r.a}`;
    const b = `ent|${r.b}`;
    if (!nodes.has(a) || !nodes.has(b)) continue;
    edges.push({ id: `rel|${r.a}|${r.b}|${r.predicate}`, source: a, target: b, label: r.predicate.toUpperCase(), title: r.description ?? r.predicate });
  }
  const facts = await cypher<{ chunkId: string; subject: string; attribute: string; value: string }>(
    `MATCH (f:Fact {sourceId: $sourceId}) RETURN f.chunkId AS chunkId, f.subject AS subject, f.attribute AS attribute, f.value AS value LIMIT 40`,
    { sourceId },
  );
  facts.forEach((f, i) => {
    const sec = sectionOf.get(f.chunkId);
    if (!sec) return;
    const id = `fact|${i}`;
    nodes.set(id, { id, label: f.value, kind: "fact", weight: 1, title: `${f.subject} · ${f.attribute}: ${f.value}`, sourceId: doc.id, chunkId: f.chunkId });
    edges.push({ id: `rule|${id}`, source: sec, target: id, label: `${f.attribute}`.toUpperCase(), tone: "default", title: `${f.subject} · ${f.attribute}` });
  });
  // Contradictions stated inside the document itself.
  const internal = (await listConflicts([sourceId], 50)).filter((c) => c.leftSourceId === sourceId && c.rightSourceId === sourceId);
  internal.forEach((c, i) => {
    const sec = c.leftChunkId ? sectionOf.get(c.leftChunkId) : undefined;
    if (!sec) return;
    const id = `inconf|${i}`;
    nodes.set(id, { id, label: `${c.leftText} ⟷ ${c.rightText}`, kind: "conflict", weight: 2, alert: true, title: c.reason ?? "", sourceId: doc.id, chunkId: c.leftChunkId ?? undefined });
    edges.push({ id: `inc|${id}`, source: sec, target: id, label: "MÂU THUẪN", tone: "danger" });
  });
  return { nodes: [...nodes.values()], edges };
}
