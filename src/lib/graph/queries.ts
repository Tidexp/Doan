import neo4j from "neo4j-driver";
import { getNeo4j } from "./client";
import type {
  ExtractedConflict,
  ExtractedEntity,
  ExtractedFact,
  ExtractedRelation,
} from "@/lib/rag/extract";

export type GraphPayload = {
  sourceId: string;
  chunkId: string;
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
  conflicts: ExtractedConflict[];
  facts?: ExtractedFact[];
};

export async function upsertGraphBatch(payloads: GraphPayload[]) {
  const neo = getNeo4j();
  if (!neo || payloads.length === 0) return;

  const session = neo.session();
  try {
    const entities = payloads.flatMap((p) =>
      p.entities.map((e) => ({
        canonicalLabel: e.canonicalLabel,
        label: e.label,
        type: e.type,
        description: e.description ?? "",
        sourceId: p.sourceId,
        chunkId: p.chunkId,
      })),
    );
    const relations = payloads.flatMap((p) =>
      p.relations.map((r) => ({
        from: r.from,
        to: r.to,
        predicate: r.predicate,
        description: r.description ?? "",
        strength: r.strength ?? 5,
        sourceId: p.sourceId,
        chunkId: p.chunkId,
      })),
    );
    const conflicts = payloads.flatMap((p) =>
      p.conflicts.map((c) => ({
        left: c.left,
        right: c.right,
        reason: c.reason,
        sourceId: p.sourceId,
        chunkId: p.chunkId,
      })),
    );

    // UNWIND batch writes — never insert one node per round-trip.
    if (entities.length) {
      await session.run(
        `
        UNWIND $rows AS row
        MERGE (e:Entity {canonicalLabel: row.canonicalLabel, sourceId: row.sourceId, chunkId: row.chunkId})
        SET e.label = row.label, e.type = row.type, e.description = row.description
        WITH e, row
        // A label merged into another concept (entity resolution) follows its alias.
        OPTIONAL MATCH (:Alias {key: row.canonicalLabel})-[:ALIAS_OF]->(target:Concept)
        WITH e, row, coalesce(target.key, row.canonicalLabel) AS conceptKey
        // One Concept per canonical label links every mention across chunks and documents.
        MERGE (c:Concept {key: conceptKey})
        ON CREATE SET c.label = row.label
        MERGE (e)-[:INSTANCE_OF]->(c)
        `,
        { rows: entities },
      );
    }

    if (relations.length) {
      await session.run(
        `
        UNWIND $rows AS row
        MATCH (a:Entity {canonicalLabel: row.from, sourceId: row.sourceId, chunkId: row.chunkId})
        MATCH (b:Entity {canonicalLabel: row.to, sourceId: row.sourceId, chunkId: row.chunkId})
        MERGE (a)-[r:RELATES_TO {predicate: row.predicate}]->(b)
        SET r.description = row.description, r.strength = row.strength
        `,
        { rows: relations },
      );
    }

    const coOccurs = payloads.flatMap((p) => {
      const labels = p.entities.map((e) => e.canonicalLabel).slice(0, 15);
      const pairs: Array<{
        from: string;
        to: string;
        sourceId: string;
        chunkId: string;
      }> = [];
      for (let i = 0; i < labels.length; i++) {
        for (let j = i + 1; j < labels.length; j++) {
          pairs.push({
            from: labels[i],
            to: labels[j],
            sourceId: p.sourceId,
            chunkId: p.chunkId,
          });
        }
      }
      return pairs;
    });

    if (coOccurs.length) {
      await session.run(
        `
        UNWIND $rows AS row
        MATCH (a:Entity {canonicalLabel: row.from, sourceId: row.sourceId, chunkId: row.chunkId})
        MATCH (b:Entity {canonicalLabel: row.to, sourceId: row.sourceId, chunkId: row.chunkId})
        MERGE (a)-[:RELATES_TO {predicate: "co_occurs"}]->(b)
        `,
        { rows: coOccurs },
      );
    }

    const facts = payloads.flatMap((p) =>
      (p.facts ?? []).map((f) => ({ ...f, sourceId: p.sourceId, chunkId: p.chunkId })),
    );
    if (facts.length) {
      // Facts hang off a shared Subject node, so the same subject in different
      // documents is one node: contradictions are then a 1-hop graph pattern.
      await session.run(
        `
        UNWIND $rows AS row
        MERGE (s:Subject {key: row.subjectKey})
        ON CREATE SET s.label = row.subject
        CREATE (f:Fact {
          sourceId: row.sourceId, chunkId: row.chunkId,
          subject: row.subject, attribute: row.attribute, value: row.value,
          attributeKey: row.attributeKey, valueKey: row.valueKey, topicKey: row.topicKey
        })
        CREATE (s)-[:HAS_FACT]->(f)
        `,
        { rows: facts },
      );
    }

    if (conflicts.length) {
      await session.run(
        `
        UNWIND $rows AS row
        MERGE (a:Entity {canonicalLabel: toLower(row.left), sourceId: row.sourceId, chunkId: row.chunkId})
        SET a.label = row.left, a.type = 'CLAIM'
        MERGE (b:Entity {canonicalLabel: toLower(row.right), sourceId: row.sourceId, chunkId: row.chunkId})
        SET b.label = row.right, b.type = 'CLAIM'
        MERGE (a)-[r:CONFLICTS_WITH]->(b)
        SET r.reason = row.reason
        `,
        { rows: conflicts },
      );
    }
  } finally {
    await session.close();
  }
}

/**
 * Kept for callers; duplicates live in Postgres (duplicate_flags). The former
 * version linked every same-named entity of the two documents (3 000 noise edges).
 */
export async function markDuplicateRelation(leftSourceId: string, rightSourceId: string) {
  void leftSourceId;
  void rightSourceId;
}

export type GraphHit = {
  chunkId: string;
  sourceId: string;
  entity: string;
  hops: number;
};

/**
 * Graph retrieval. Seeds are entity mentions whose label matches a query term
 * (either direction). From each seed the walk follows:
 *   - INSTANCE_OF → Concept ← INSTANCE_OF: other mentions of the same concept in
 *     other chunks/documents (hops = 1), and
 *   - RELATES_TO: entities related within a chunk, then their other mentions (hops = 2).
 * Chunks are ranked by fewest hops, then by how many seeds reach them.
 */
export async function traverseRelatedChunks(
  terms: string[],
  allowedSourceIds: string[],
  limit = 12,
  question = "",
): Promise<GraphHit[]> {
  const neo = getNeo4j();
  if (!neo || terms.length === 0 || allowedSourceIds.length === 0) return [];
  const session = neo.session();
  try {
    const result = await session.run(
      `
      MATCH (seed:Entity)
      WHERE seed.sourceId IN $allowed
        AND size(seed.canonicalLabel) >= 3
        // Whole-word matches only: Vietnamese syllables are short ("quy" ⊂ "quyền").
        AND (any(t IN $terms WHERE (" " + seed.canonicalLabel + " ") CONTAINS (" " + t + " "))
             OR (" " + $question + " ") CONTAINS (" " + seed.canonicalLabel + " "))
      WITH seed LIMIT 60
      // Specificity: a concept mentioned in many chunks says little about any one of them.
      OPTIONAL MATCH (seed)-[:INSTANCE_OF]->(:Concept)<-[:INSTANCE_OF]-(mention:Entity)
      WITH seed, count(DISTINCT mention.chunkId) AS df
      CALL (seed) {
        RETURN seed.chunkId AS chunkId, seed.sourceId AS sourceId, seed.label AS entity, 0 AS hops
        UNION
        MATCH (seed)-[:INSTANCE_OF]->(:Concept)<-[:INSTANCE_OF]-(m:Entity)
        WHERE m.sourceId IN $allowed AND m.chunkId <> seed.chunkId
        RETURN m.chunkId AS chunkId, m.sourceId AS sourceId, m.label AS entity, 1 AS hops
        UNION
        MATCH (seed)-[r:RELATES_TO]-(n:Entity)-[:INSTANCE_OF]->(:Concept)<-[:INSTANCE_OF]-(m:Entity)
        WHERE r.predicate <> "co_occurs" AND m.sourceId IN $allowed AND m.chunkId <> seed.chunkId
        RETURN m.chunkId AS chunkId, m.sourceId AS sourceId, m.label AS entity, 2 AS hops
      }
      WITH chunkId, sourceId, entity, hops, 1.0 / (hops + 1) / (1.0 + log(toFloat(df + 1))) AS weight
      WITH chunkId, sourceId, min(hops) AS hops, sum(weight) AS score, collect(entity)[0] AS entity
      RETURN chunkId, sourceId, entity, hops
      ORDER BY score DESC
      LIMIT $limit
      `,
      {
        terms: terms.map((t) => t.toLowerCase()),
        question: question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(),
        allowed: allowedSourceIds,
        limit: neo4j.int(limit),
      },
    );
    return result.records.map((record) => ({
      chunkId: record.get("chunkId") as string,
      sourceId: record.get("sourceId") as string,
      entity: record.get("entity") as string,
      hops: Number(record.get("hops")),
    }));
  } finally {
    await session.close();
  }
}

/** Link existing Entity mentions to shared Concept nodes (graphs built before Concepts existed). */
export async function backfillConcepts() {
  const neo = getNeo4j();
  if (!neo) return 0;
  const result = await neo.executeQuery(`
    MATCH (e:Entity) WHERE NOT (e)-[:INSTANCE_OF]->(:Concept)
    // Follow entity-resolution aliases so merged concepts are not recreated.
    OPTIONAL MATCH (:Alias {key: e.canonicalLabel})-[:ALIAS_OF]->(t:Concept)
    WITH e, coalesce(t.key, e.canonicalLabel) AS conceptKey
    MERGE (c:Concept {key: conceptKey})
    ON CREATE SET c.label = e.label
    MERGE (e)-[:INSTANCE_OF]->(c)
    RETURN count(e) AS linked
  `);
  return Number(result.records[0]?.get("linked") ?? 0);
}

export type TopicFact = { sourceId: string; chunkId: string; subject: string; attribute: string; value: string };

/**
 * Every fact about one subject + attribute across all documents: the knowledge
 * graph neighbourhood of a conflict (who else states a value for it, and which).
 */
export async function factsForTopic(subject: string, attribute: string, limit = 60): Promise<TopicFact[]> {
  const neo = getNeo4j();
  if (!neo) return [];
  const { factKey, topicKey } = await import("@/lib/rag/extract");
  const result = await neo.executeQuery(
    `
    MATCH (s:Subject)-[:HAS_FACT]->(f:Fact)
    WHERE f.topicKey = $topic OR (s.key = $subjectKey AND f.attributeKey = $attributeKey)
    RETURN DISTINCT f.sourceId AS sourceId, f.chunkId AS chunkId, s.label AS subject,
           f.attribute AS attribute, f.value AS value
    LIMIT ${Math.max(1, Math.floor(limit))}
    `,
    { topic: topicKey(subject, attribute), subjectKey: factKey(subject), attributeKey: factKey(attribute) },
  );
  return result.records.map((r) => r.toObject() as TopicFact);
}

/** Give facts written before topicKey existed their key (idempotent). */
export async function backfillFactTopicKeys() {
  const neo = getNeo4j();
  if (!neo) return 0;
  const { topicKey } = await import("@/lib/rag/extract");
  const missing = await neo.executeQuery(
    `MATCH (f:Fact) WHERE f.topicKey IS NULL RETURN elementId(f) AS id, f.subject AS subject, f.attribute AS attribute`,
  );
  const rows = missing.records.map((r) => ({
    id: r.get("id") as string,
    key: topicKey(String(r.get("subject") ?? ""), String(r.get("attribute") ?? "")),
  }));
  for (let i = 0; i < rows.length; i += 1000) {
    await neo.executeQuery(
      `UNWIND $rows AS row MATCH (f:Fact) WHERE elementId(f) = row.id SET f.topicKey = row.key`,
      { rows: rows.slice(i, i + 1000) },
    );
  }
  return rows.length;
}

export async function deleteGraphBySourceId(sourceId: string) {
  const neo = getNeo4j();
  if (!neo) return;
  const session = neo.session();
  try {
    // Delete all entities and relationships for this source
    await session.run(
      `
      MATCH (e:Entity {sourceId: $sourceId})
      DETACH DELETE e
      `,
      { sourceId },
    );
    await session.run(`MATCH (f:Fact {sourceId: $sourceId}) DETACH DELETE f`, { sourceId });
    await session.run(`MATCH (c:Concept) WHERE NOT (c)<-[:INSTANCE_OF]-() DELETE c`);
    await session.run(`MATCH (s:Subject) WHERE NOT (s)-[:HAS_FACT]->() DELETE s`);
  } finally {
    await session.close();
  }
}

export async function deleteGraphByChunkId(sourceId: string, chunkId: string) {
  const neo = getNeo4j();
  if (!neo) return;
  const session = neo.session();
  try {
    await session.run(
      `
      MATCH (e:Entity {sourceId: $sourceId, chunkId: $chunkId})
      DETACH DELETE e
      `,
      { sourceId, chunkId },
    );
    await session.run(`MATCH (f:Fact {sourceId: $sourceId, chunkId: $chunkId}) DETACH DELETE f`, {
      sourceId,
      chunkId,
    });
  } finally {
    await session.close();
  }
}
