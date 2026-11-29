import neo4j, { Driver } from "neo4j-driver";
import { hasNeo4j } from "@/lib/env";

let driver: Driver | null = null;

export function getNeo4j(): Driver | null {
  if (!hasNeo4j()) return null;
  if (!driver) {
    driver = neo4j.driver(
      process.env.NEO4J_URI!,
      neo4j.auth.basic(
        process.env.NEO4J_USERNAME!,
        process.env.NEO4J_PASSWORD!,
      ),
    );
  }
  return driver;
}

export async function ensureGraphIndexes() {
  const neo = getNeo4j();
  if (!neo) return;
  const session = neo.session();
  try {
    await session.run(
      "CREATE INDEX entity_canonical IF NOT EXISTS FOR (n:Entity) ON (n.canonicalLabel, n.sourceId)",
    );
    await session.run(
      "CREATE INDEX entity_chunk IF NOT EXISTS FOR (n:Entity) ON (n.chunkId)",
    );
    await session.run("CREATE CONSTRAINT subject_key IF NOT EXISTS FOR (s:Subject) REQUIRE s.key IS UNIQUE");
    await session.run("CREATE INDEX fact_source IF NOT EXISTS FOR (f:Fact) ON (f.sourceId)");
    await session.run("CREATE INDEX fact_topic IF NOT EXISTS FOR (f:Fact) ON (f.topicKey)");
    await session.run("CREATE CONSTRAINT alias_key IF NOT EXISTS FOR (a:Alias) REQUIRE a.key IS UNIQUE");
    await session.run("CREATE CONSTRAINT community_id IF NOT EXISTS FOR (c:Community) REQUIRE c.id IS UNIQUE");
    await session.run("CREATE INDEX entity_source IF NOT EXISTS FOR (e:Entity) ON (e.sourceId)");
    await session.run("CREATE CONSTRAINT concept_key IF NOT EXISTS FOR (c:Concept) REQUIRE c.key IS UNIQUE");
  } finally {
    await session.close();
  }
}
