/**
 * Take apart what earlier builds merged and merge-groups.ts would not merge today.
 * Every mention still carries the name it was written with (Entity.canonicalLabel),
 * so nothing has to be extracted again. Rebuild the communities afterwards: the new
 * concepts are in none yet.
 */
import { graphTransaction, withGraph } from "@/lib/graph/client";
import { compatibleParts, whyDifferent } from "@/lib/graph/merge-groups";

type Row = Record<string, unknown>;
type Run = (query: string, params?: Record<string, unknown>) => Promise<{ records: Array<{ toObject(): Row }> }>;

export type MergedConcept = {
  key: string;
  /** Names that stay with the concept (its own key included). */
  kept: Array<{ name: string; mentions: number }>;
  /** Names that become concepts of their own, a few together if they are the same thing. */
  split: Array<{ key: string; label: string; names: string[]; mentions: number; reason: string }>;
};

/** Every concept that stands for more than one name, and how its names fall apart. */
async function plan(run: Run): Promise<MergedConcept[]> {
  const read = async <T>(query: string) => (await run(query)).records.map((record) => record.toObject() as T);
  const concepts = await read<{ key: string; aliases: string[] }>(
    `MATCH (a:Alias)-[:ALIAS_OF]->(c:Concept) RETURN c.key AS key, collect(a.key) AS aliases ORDER BY key`,
  );
  const mentions = await read<{ concept: string; name: string; label: string; n: number }>(
    `MATCH (:Alias)-[:ALIAS_OF]->(c:Concept) WITH DISTINCT c
     MATCH (e:Entity)-[:INSTANCE_OF]->(c)
     RETURN c.key AS concept, e.canonicalLabel AS name, e.label AS label, toFloat(count(e)) AS n
     ORDER BY n DESC, label`,
  );
  return concepts.map(({ key, aliases }) => {
    const own = mentions.filter((m) => m.concept === key);
    const count = (name: string) => own.reduce((sum, m) => sum + (m.name === name ? m.n : 0), 0);
    const names = [...new Set([key, ...aliases, ...own.map((m) => m.name)])];
    const [main, ...others] = compatibleParts(names, (name) => (name === key ? Infinity : count(name)));
    return {
      key,
      kept: main.map((name) => ({ name, mentions: count(name) })),
      split: others.map((part) => ({
        key: part[0],
        label: own.find((m) => m.name === part[0])?.label ?? part[0],
        names: part,
        mentions: part.reduce((sum, name) => sum + count(name), 0),
        reason: whyDifferent(main.find((name) => whyDifferent(name, part[0]))!, part[0])!,
      })),
    };
  });
}

/** What would be split; writes nothing. */
export function plannedSplits() {
  return withGraph((neo) => plan((query, params) => neo.executeQuery(query, params, { routing: "READ" })));
}

/** Split them, all or nothing: every mention must end up with exactly the one concept it had a link to. */
export function splitWrongMerges() {
  return graphTransaction(async (tx) => {
    const links = async () => {
      const { records } = await tx.run(
        `MATCH (e:Entity)-[r:INSTANCE_OF]->() WITH e, count(r) AS links
         RETURN toFloat(count(e)) AS mentions, toFloat(max(links)) AS most`,
      );
      return records[0].toObject() as { mentions: number; most: number };
    };
    const before = await links();
    const merged = await plan((query, params) => tx.run(query, params));
    const rows = merged.flatMap((concept) => concept.split.map((part) => ({ from: concept.key, ...part })));
    await tx.run(
      `UNWIND $rows AS row
       MATCH (old:Concept {key: row.from})
       REMOVE old.description
       MERGE (new:Concept {key: row.key})
       ON CREATE SET new.label = row.label
       WITH old, new, row
       CALL (old, new, row) {
         MATCH (e:Entity)-[r:INSTANCE_OF]->(old) WHERE e.canonicalLabel IN row.names
         DELETE r
         MERGE (e)-[:INSTANCE_OF]->(new)
       }
       CALL (old, new, row) {
         MATCH (a:Alias)-[r:ALIAS_OF]->(old) WHERE a.key IN row.names
         DELETE r
         MERGE (a)-[:ALIAS_OF]->(new)
       }`,
      { rows },
    );
    // A name that is a concept again, and names nobody uses any more.
    await tx.run(`MATCH (a:Alias)-[:ALIAS_OF]->(c:Concept) WHERE a.key = c.key DETACH DELETE a`);
    await tx.run(
      `MATCH (c:Concept) WHERE c.key IN $keys AND NOT (c)<-[:INSTANCE_OF]-()
       OPTIONAL MATCH (a:Alias)-[:ALIAS_OF]->(c) DETACH DELETE a, c`,
      { keys: rows.flatMap((row) => [row.from, row.key]) },
    );
    const after = await links();
    if (after.mentions !== before.mentions || after.most > 1) {
      throw new Error(`Tách bị huỷ, đồ thị giữ nguyên: ${before.mentions} lượt nhắc thành ${after.mentions}, nhiều nhất ${after.most} khái niệm cho một lượt`);
    }
    return merged;
  });
}
