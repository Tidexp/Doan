import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { processingLogs } from "@/lib/db/schema";

/** Step log that sums up the graph part of one processing run. */
export const GRAPH_STEP = "graph";

export type GraphOutcome = {
  chunks: number;
  /** Chunks the LLM could not read; their previous graph data was kept. */
  failedChunks?: number;
  /** Possible contradictions the LLM could not check. */
  uncheckedConflicts?: number;
  /** Nothing was written: Neo4j unreachable, write refused… */
  error?: string;
};

/**
 * "failed": the last run left the graph as it was before. "partial": some of the
 * document is missing from it. null: no problem known.
 */
export type GraphState = "failed" | "partial" | null;

function stateOf(ok: boolean, detail: GraphOutcome | null): GraphState {
  if (!ok) return "failed";
  return detail?.failedChunks || detail?.uncheckedConflicts ? "partial" : null;
}

/**
 * State of each document's graph (all documents, or the given ones). A document
 * is "completed" once it can be searched, with or without its graph, so this is
 * told apart from the status.
 */
export async function graphStates(sourceIds?: string[]) {
  const rows = await db
    .selectDistinctOn([processingLogs.sourceId], {
      sourceId: processingLogs.sourceId,
      ok: processingLogs.ok,
      detail: processingLogs.detail,
    })
    .from(processingLogs)
    .where(and(eq(processingLogs.step, GRAPH_STEP), sourceIds ? inArray(processingLogs.sourceId, sourceIds) : undefined))
    .orderBy(processingLogs.sourceId, desc(processingLogs.createdAt));
  return new Map(rows.map((row) => [row.sourceId, stateOf(row.ok, row.detail as GraphOutcome | null)]));
}
