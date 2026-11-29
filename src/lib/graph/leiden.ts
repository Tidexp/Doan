/**
 * Leiden community detection (Traag, Waltman & van Eck, 2019) on a weighted,
 * undirected graph, maximising modularity with a resolution parameter.
 *
 *   1. Local moving: visit nodes from a queue, move each to the neighbouring
 *      community with the largest modularity gain.
 *   2. Refinement: inside every community, start from singletons and merge
 *      only well-connected nodes into well-connected sub-communities. This is
 *      what Leiden adds over Louvain: communities are guaranteed connected.
 *   3. Aggregation: refined sub-communities become nodes of a smaller graph,
 *      initially placed in their community from step 1; repeat.
 *
 * The refinement picks the best merge instead of a random one (θ → 0) so the
 * result is deterministic for a given input, which keeps community ids and
 * reports stable between rebuilds. Input order is shuffled with a fixed seed.
 */

export type WeightedEdge = readonly [number, number, number];

type Graph = {
  n: number;
  adj: Array<Map<number, number>>; // neighbour -> weight (self loop stored once with its full weight)
  /** Internal weight of a node (edges inside an aggregated sub-community). */
  self: number[];
  degree: number[]; // weighted degree, self loops counted twice
  m2: number; // 2 * total edge weight
};

function buildGraph(n: number, edges: Iterable<WeightedEdge>, self: number[] = new Array(n).fill(0)): Graph {
  const adj = Array.from({ length: n }, () => new Map<number, number>());
  for (const [a, b, w] of edges) {
    if (!(w > 0) || a === b) continue;
    adj[a].set(b, (adj[a].get(b) ?? 0) + w);
    adj[b].set(a, (adj[b].get(a) ?? 0) + w);
  }
  const degree = adj.map((m, i) => [...m.values()].reduce((s, w) => s + w, 0) + 2 * self[i]);
  return { n, adj, self, degree, m2: degree.reduce((s, d) => s + d, 0) };
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(n: number, rand: () => number) {
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Phase 1: queue-based local moving. Returns true if any node moved. */
function moveNodes(g: Graph, comm: number[], gamma: number, rand: () => number) {
  const tot = new Map<number, number>();
  comm.forEach((c, i) => tot.set(c, (tot.get(c) ?? 0) + g.degree[i]));
  const queue = shuffled(g.n, rand);
  const inQueue = new Array(g.n).fill(true);
  let moved = false;
  let nextFree = Math.max(...comm) + 1;
  while (queue.length) {
    const v = queue.shift()!;
    inQueue[v] = false;
    const kv = g.degree[v];
    if (kv === 0) continue;
    const own = comm[v];
    // Weights from v to each neighbouring community.
    const links = new Map<number, number>();
    for (const [u, w] of g.adj[v]) links.set(comm[u], (links.get(comm[u]) ?? 0) + w);
    tot.set(own, tot.get(own)! - kv);
    const gain = (c: number) => (links.get(c) ?? 0) - (gamma * kv * (tot.get(c) ?? 0)) / g.m2;
    let best = own;
    let bestGain = gain(own);
    for (const c of links.keys()) {
      const gc = gain(c);
      if (gc > bestGain + 1e-12) {
        best = c;
        bestGain = gc;
      }
    }
    // An empty community (gain 0) is also a candidate.
    if (bestGain < -1e-12) best = nextFree++;
    tot.set(best, (tot.get(best) ?? 0) + kv);
    if (best !== own) {
      comm[v] = best;
      moved = true;
      for (const u of g.adj[v].keys()) {
        if (comm[u] !== best && !inQueue[u]) {
          queue.push(u);
          inQueue[u] = true;
        }
      }
    }
  }
  return moved;
}

/**
 * Phase 2: refine each community into well-connected sub-communities.
 * Returns the refined membership (sub-community per node).
 */
function refine(g: Graph, comm: number[], gamma: number, rand: () => number) {
  const refined = Array.from({ length: g.n }, (_, i) => i);
  const subTot = g.degree.slice(); // total degree of each refined sub-community
  const members = new Map<number, number[]>();
  comm.forEach((c, i) => members.set(c, [...(members.get(c) ?? []), i]));
  const commTot = new Map<number, number>();
  comm.forEach((c, i) => commTot.set(c, (commTot.get(c) ?? 0) + g.degree[i]));

  for (const [c, nodes] of members) {
    if (nodes.length < 2) continue;
    const totC = commTot.get(c)!;
    const inC = new Set(nodes);
    // Weight from each node to the rest of its community.
    const toRest = new Map(nodes.map((v) => [v, [...g.adj[v]].reduce((s, [u, w]) => (inC.has(u) ? s + w : s), 0)]));
    const singleton = new Set(nodes);
    for (const idx of shuffled(nodes.length, rand)) {
      const v = nodes[idx];
      if (!singleton.has(v)) continue; // already merged into a sub-community
      const kv = g.degree[v];
      // v must be well connected to its community.
      if (toRest.get(v)! < (gamma * kv * (totC - kv)) / g.m2) continue;
      const links = new Map<number, number>();
      for (const [u, w] of g.adj[v]) if (inC.has(u) && refined[u] !== refined[v]) links.set(refined[u], (links.get(refined[u]) ?? 0) + w);
      let best = -1;
      let bestGain = 0;
      for (const [s, w] of links) {
        const totS = subTot[s];
        // Target sub-community must itself be well connected to the community.
        const sNodes = nodes.filter((x) => refined[x] === s);
        const sToRest = sNodes.reduce(
          (acc, x) => acc + [...g.adj[x]].reduce((t, [u, wu]) => (inC.has(u) && refined[u] !== s ? t + wu : t), 0),
          0,
        );
        if (sToRest < (gamma * totS * (totC - totS)) / g.m2) continue;
        const gainS = w - (gamma * kv * totS) / g.m2;
        if (gainS > bestGain + 1e-12) {
          bestGain = gainS;
          best = s;
        }
      }
      if (best >= 0) {
        subTot[best] += kv;
        subTot[refined[v]] -= kv;
        refined[v] = best;
        singleton.delete(v);
        for (const x of nodes) if (refined[x] === best) singleton.delete(x);
      }
    }
  }
  return refined;
}

/** Collapse each refined sub-community into one node. */
function aggregate(g: Graph, refined: number[]) {
  const ids = new Map<number, number>();
  for (const r of refined) if (!ids.has(r)) ids.set(r, ids.size);
  const map = refined.map((r) => ids.get(r)!);
  const edges = new Map<string, number>();
  const selfW = new Array(ids.size).fill(0);
  // Internal weight already folded into a node at earlier levels stays internal.
  for (let v = 0; v < g.n; v++) selfW[map[v]] += g.self[v];
  for (let v = 0; v < g.n; v++) {
    for (const [u, w] of g.adj[v]) {
      if (u < v) continue;
      const a = map[v];
      const b = map[u];
      if (a === b) selfW[a] += w;
      else {
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(key, (edges.get(key) ?? 0) + w);
      }
    }
  }
  // Internal weight stays in the degree (as a self loop) so modularity is unchanged.
  const agg = buildGraph(
    ids.size,
    [...edges].map(([k, w]) => {
      const [a, b] = k.split("|").map(Number);
      return [a, b, w] as const;
    }),
    selfW,
  );
  return { agg, map };
}

export type LeidenOptions = { resolution?: number; seed?: number; maxLevels?: number };

/** Community id (0..k-1, by decreasing size) for every node. */
export function leiden(n: number, edges: Iterable<WeightedEdge>, options: LeidenOptions = {}): number[] {
  const gamma = options.resolution ?? 1;
  const rand = mulberry32(options.seed ?? 42);
  let g = buildGraph(n, edges);
  // membership of original nodes -> node of the current aggregate graph
  let nodeOf = Array.from({ length: n }, (_, i) => i);
  let comm = Array.from({ length: n }, (_, i) => i);
  for (let level = 0; level < (options.maxLevels ?? 20); level++) {
    const moved = moveNodes(g, comm, gamma, rand);
    const refined = refine(g, comm, gamma, rand);
    const distinct = new Set(refined).size;
    if (!moved && distinct === g.n) break; // nothing left to merge
    const { agg, map } = aggregate(g, refined);
    // Aggregate nodes start in the (non-refined) community of their members.
    const start = new Array(agg.n);
    refined.forEach((r, v) => {
      start[map[v]] = comm[v];
    });
    nodeOf = nodeOf.map((x) => map[x]);
    g = agg;
    comm = start;
    if (agg.n <= 1) break;
  }
  // Final communities of original nodes, renumbered by decreasing size.
  const raw = nodeOf.map((x) => comm[x]);
  const sizes = new Map<number, number>();
  raw.forEach((c) => sizes.set(c, (sizes.get(c) ?? 0) + 1));
  const order = [...sizes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([c]) => c);
  const rank = new Map(order.map((c, i) => [c, i]));
  return raw.map((c) => rank.get(c)!);
}

/** Newman modularity of a partition (for reporting). */
export function modularity(n: number, edges: Iterable<WeightedEdge>, membership: number[], resolution = 1) {
  const g = buildGraph(n, edges);
  if (g.m2 === 0) return 0;
  let inside = 0;
  const tot = new Map<number, number>();
  for (let v = 0; v < n; v++) {
    tot.set(membership[v], (tot.get(membership[v]) ?? 0) + g.degree[v]);
    for (const [u, w] of g.adj[v]) if (membership[u] === membership[v]) inside += w;
  }
  let expected = 0;
  for (const t of tot.values()) expected += (t / g.m2) ** 2;
  return inside / g.m2 - resolution * expected;
}

/** Split every set of nodes into connected components (used for sanity checks / tests). */
export function connectedComponents(n: number, edges: Iterable<WeightedEdge>, nodes: number[]) {
  const inSet = new Set(nodes);
  const g = buildGraph(n, edges);
  const seen = new Set<number>();
  const parts: number[][] = [];
  for (const start of nodes) {
    if (seen.has(start)) continue;
    const part: number[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const v = stack.pop()!;
      part.push(v);
      for (const u of g.adj[v].keys()) if (inSet.has(u) && !seen.has(u)) {
        seen.add(u);
        stack.push(u);
      }
    }
    parts.push(part);
  }
  return parts;
}
