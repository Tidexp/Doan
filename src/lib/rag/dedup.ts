import pLimit from "p-limit";
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { documentChunks, duplicateFlags } from "@/lib/db/schema";
import { markDuplicateRelation } from "@/lib/graph/queries";
import { halfvecDistance } from "./retrieve";

const DUP_THRESHOLD = 0.92;

export async function flagNearDuplicates(sourceId: string) {
  const [other] = await db
    .select({ id: documentChunks.id })
    .from(documentChunks)
    .where(and(ne(documentChunks.sourceId, sourceId), isNotNull(documentChunks.embedding)))
    .limit(1);
  if (!other) return 0;

  const chunks = await db
    .select({ id: documentChunks.id, embedding: documentChunks.embedding })
    .from(documentChunks)
    .where(and(eq(documentChunks.sourceId, sourceId), isNotNull(documentChunks.embedding)));

  if (chunks.length === 0) return 0;

  const relatedSources = new Set<string>();
  const limit = pLimit(4);
  const counts = await Promise.all(
    chunks.map((chunk) =>
      limit(async () => {
        if (!chunk.embedding) return 0;
        const distance = halfvecDistance(chunk.embedding);
        // ORDER BY the indexed expression so HNSW serves the nearest neighbours,
        // then apply the similarity threshold on that small set.
        const nearest = await db
          .select({ id: documentChunks.id, sourceId: documentChunks.sourceId, distance })
          .from(documentChunks)
          .where(and(ne(documentChunks.sourceId, sourceId), isNotNull(documentChunks.embedding)))
          .orderBy(asc(distance))
          .limit(5);
        const hits = nearest.filter((hit) => 1 - Number(hit.distance) > DUP_THRESHOLD);
        if (hits.length === 0) return 0;

        await db.insert(duplicateFlags).values(
          hits.map((hit) => ({
            leftSourceId: sourceId,
            rightSourceId: hit.sourceId,
            leftChunkId: chunk.id,
            rightChunkId: hit.id,
            similarity: 1 - Number(hit.distance),
          })),
        );
        hits.forEach((hit) => relatedSources.add(hit.sourceId));
        return hits.length;
      }),
    ),
  );

  await Promise.all([...relatedSources].map((otherId) => markDuplicateRelation(sourceId, otherId)));
  return counts.reduce((a, b) => a + b, 0);
}
