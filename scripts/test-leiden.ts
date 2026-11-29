/**
 * Leiden sanity tests on graphs with known answers.  npm run test:leiden
 */
import assert from "node:assert/strict";
import { leiden, modularity, connectedComponents, type WeightedEdge } from "../src/lib/graph/leiden";
function cliques(k: number, size: number) {
  const e: WeightedEdge[] = [];
  for (let c = 0; c < k; c++) {
    for (let i = 0; i < size; i++) for (let j = i + 1; j < size; j++) e.push([c * size + i, c * size + j, 1]);
    e.push([c * size, ((c + 1) % k) * size + 1, 1]); // ring link
  }
  return e;
}
// 1. Ring of 8 cliques of 6: expected 8 communities of 6
let e = cliques(8, 6); let m = leiden(48, e);
console.log("ring of cliques:", new Set(m).size, "communities, Q =", modularity(48, e, m).toFixed(3));
assert.equal(new Set(m).size, 8);
// 2. Zachary karate club (classic): expected ~4 communities, Q ~0.42
const karate = [[1,2],[1,3],[1,4],[1,5],[1,6],[1,7],[1,8],[1,9],[1,11],[1,12],[1,13],[1,14],[1,18],[1,20],[1,22],[1,32],[2,3],[2,4],[2,8],[2,14],[2,18],[2,20],[2,22],[2,31],[3,4],[3,8],[3,9],[3,10],[3,14],[3,28],[3,29],[3,33],[4,8],[4,13],[4,14],[5,7],[5,11],[6,7],[6,11],[6,17],[7,17],[9,31],[9,33],[9,34],[10,34],[14,34],[15,33],[15,34],[16,33],[16,34],[19,33],[19,34],[20,34],[21,33],[21,34],[23,33],[23,34],[24,26],[24,28],[24,30],[24,33],[24,34],[25,26],[25,28],[25,32],[26,32],[27,30],[27,34],[28,34],[29,32],[29,34],[30,33],[30,34],[31,33],[31,34],[32,33],[32,34],[33,34]];
e = karate.map(([a,b]) => [a-1,b-1,1] as const); m = leiden(34, e);
console.log("karate:", new Set(m).size, "communities, Q =", modularity(34, e, m).toFixed(4), "(best known 0.4198)");
assert.ok(modularity(34, e, m) > 0.419, "karate modularity should reach the known optimum 0.4198");
// connectivity guarantee
const bad = [...new Set(m)].filter(c => connectedComponents(34, e, m.map((x,i)=>x===c?i:-1).filter(i=>i>=0)).length > 1);
console.log("disconnected communities:", bad.length);
assert.equal(bad.length, 0);
// 3. determinism
assert.deepEqual(leiden(34, e), m);
console.log("deterministic: true");
// 4. isolated nodes + empty edges
assert.deepEqual(leiden(3, []), [0, 1, 2]);
console.log("✓ all Leiden tests passed");
