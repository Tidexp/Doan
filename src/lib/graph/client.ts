import neo4j, { type Driver, type ManagedTransaction } from "neo4j-driver";
import { hasNeo4j } from "@/lib/env";

let driver: Driver | null = null;

/**
 * Inside the web server someone is waiting for the page, so an unreachable
 * Neo4j is given up on within seconds. The worker and the scripts can wait.
 */
const interactive = Boolean(process.env.NEXT_RUNTIME);

/** How long one call may take, from asking to the last row. A write may first have to wait for another one. */
const LIMIT_MS = interactive ? { read: 8_000, write: 20_000 } : { read: 60_000, write: 10 * 60_000 };

export function getNeo4j(): Driver | null {
  if (!hasNeo4j()) return null;
  if (!driver) {
    driver = neo4j.driver(
      process.env.NEO4J_URI!,
      neo4j.auth.basic(
        process.env.NEO4J_USERNAME!,
        process.env.NEO4J_PASSWORD!,
      ),
      interactive
        ? { connectionTimeout: 3_000, connectionAcquisitionTimeout: 8_000, maxTransactionRetryTime: 2_000 }
        : { connectionTimeout: 10_000, maxTransactionRetryTime: 60_000 },
    );
  }
  return driver;
}

const PAUSE_MS = 5 * 60_000;
let unreachableUntil = 0;

/** False for five minutes after a lost connection: answers go without the graph instead of each waiting for it. */
export function graphReachable() {
  return hasNeo4j() && Date.now() >= unreachableUntil;
}

class NoAnswerError extends Error {}

/** The driver's own timeouts end once it is connected: it would wait for good on a server that has frozen. */
function answerWithin<T>(ms: number, call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswerError(`Neo4j did not answer within ${ms / 1000} s`)), ms);
  });
  return Promise.race([call, tooLate]).finally(() => clearTimeout(timer));
}

function connectionLost(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return (
    error instanceof NoAnswerError ||
    code === neo4j.error.SERVICE_UNAVAILABLE ||
    code === neo4j.error.SESSION_EXPIRED ||
    /acquisition timed out/i.test(message ?? "")
  );
}

/** Run a graph call with a time limit, and remember whether the database answered (see graphReachable). */
export async function withGraph<T>(work: (neo: Driver) => Promise<T>, limitMs = LIMIT_MS.read): Promise<T> {
  const neo = getNeo4j();
  if (!neo) throw new Error("Neo4j is not configured");
  try {
    const result = await answerWithin(limitMs, work(neo));
    unreachableUntil = 0;
    return result;
  } catch (error) {
    if (connectionLost(error)) unreachableUntil = Date.now() + PAUSE_MS;
    if (error instanceof NoAnswerError && driver === neo) {
      // Its open connections are as dead as this one: start over with new ones.
      driver = null;
      void neo.close().catch(() => undefined);
    }
    throw error;
  }
}

/**
 * Everything in `work` happens or nothing does, and only one such transaction
 * runs at a time. Documents share concepts: writes that overlap deadlock, or
 * link to a concept that the other one is just deleting. The first statement
 * locks one node until the end, so the next writer waits instead.
 */
export async function graphTransaction<T>(work: (tx: ManagedTransaction) => Promise<T>): Promise<T> {
  return withGraph(async (neo) => {
    const session = neo.session();
    try {
      return await session.executeWrite(async (tx) => {
        await tx.run(`MERGE (l:WriteLock {id: 1}) SET l.takenAt = timestamp()`);
        return work(tx);
      });
    } finally {
      await session.close();
    }
  }, LIMIT_MS.write);
}

export async function ensureGraphIndexes() {
  if (!hasNeo4j()) return;
  for (const statement of [
    "CREATE CONSTRAINT write_lock_id IF NOT EXISTS FOR (l:WriteLock) REQUIRE l.id IS UNIQUE",
    "CREATE INDEX entity_canonical IF NOT EXISTS FOR (n:Entity) ON (n.canonicalLabel, n.sourceId)",
    "CREATE INDEX entity_chunk IF NOT EXISTS FOR (n:Entity) ON (n.chunkId)",
    "CREATE CONSTRAINT subject_key IF NOT EXISTS FOR (s:Subject) REQUIRE s.key IS UNIQUE",
    "CREATE INDEX fact_source IF NOT EXISTS FOR (f:Fact) ON (f.sourceId)",
    "CREATE INDEX fact_topic IF NOT EXISTS FOR (f:Fact) ON (f.topicKey)",
    "CREATE CONSTRAINT alias_key IF NOT EXISTS FOR (a:Alias) REQUIRE a.key IS UNIQUE",
    "CREATE CONSTRAINT community_id IF NOT EXISTS FOR (c:Community) REQUIRE c.id IS UNIQUE",
    "CREATE INDEX entity_source IF NOT EXISTS FOR (e:Entity) ON (e.sourceId)",
    "CREATE CONSTRAINT concept_key IF NOT EXISTS FOR (c:Concept) REQUIRE c.key IS UNIQUE",
  ]) {
    await withGraph((neo) => neo.executeQuery(statement));
  }
}
