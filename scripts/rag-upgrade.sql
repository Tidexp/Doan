-- RAG upgrade (docs/RAG-ROADMAP.md, phase 1 + 3 + 5). Safe to run repeatedly.
-- Requires pgvector >= 0.7 (halfvec) and the contrib extension unaccent.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- unaccent() is only STABLE, so it cannot back a generated column or index directly.
-- Pinning the dictionary makes this wrapper safe to mark IMMUTABLE.
CREATE OR REPLACE FUNCTION immutable_unaccent(input text)
  RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, input) $$;

-- Accent-insensitive full-text column + GIN index.
ALTER TABLE document_chunks
  ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', immutable_unaccent(content))) STORED;

CREATE INDEX IF NOT EXISTS chunks_search_idx
  ON document_chunks USING gin (search_vector);

-- HNSW on plain vector(3072) is impossible (limit 2000 dims); index a halfvec cast instead.
DROP INDEX IF EXISTS chunks_embedding_hnsw;
CREATE INDEX IF NOT EXISTS chunks_embedding_halfvec_idx
  ON document_chunks USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);

-- New columns (also declared in schema.ts; harmless if db:push already added them).
ALTER TABLE sources ADD COLUMN IF NOT EXISTS content_hash text;
CREATE INDEX IF NOT EXISTS sources_content_hash_idx ON sources (content_hash);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS retrieval jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS feedback smallint;

-- Contradictions between documents (graph facts with the same subject + attribute, different value).
CREATE TABLE IF NOT EXISTS conflict_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  left_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  right_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  left_chunk_id uuid REFERENCES document_chunks(id) ON DELETE CASCADE,
  right_chunk_id uuid REFERENCES document_chunks(id) ON DELETE CASCADE,
  subject text,
  attribute text,
  left_text text NOT NULL,
  right_text text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conflict_left_idx ON conflict_flags (left_source_id);
CREATE INDEX IF NOT EXISTS conflict_right_idx ON conflict_flags (right_source_id);

-- Reviewer decisions on conflicts / duplicate pairs (keyed by content, survive re-detection).
CREATE TABLE IF NOT EXISTS quality_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  key text NOT NULL UNIQUE,
  left_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  right_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  status text NOT NULL,
  correct_source_id uuid REFERENCES sources(id) ON DELETE SET NULL,
  note text,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_left_idx ON quality_reviews (left_source_id);
CREATE INDEX IF NOT EXISTS review_right_idx ON quality_reviews (right_source_id);

-- Employees' reports that a conflict / duplicate warning is wrong (one per person per item).
CREATE TABLE IF NOT EXISTS quality_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  key text NOT NULL,
  left_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  right_source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  reported_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message text,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS report_key_user_idx ON quality_reports (key, reported_by);
CREATE INDEX IF NOT EXISTS report_key_idx ON quality_reports (key);

-- GraphRAG community reports (hierarchical Leiden over the concept graph).
CREATE TABLE IF NOT EXISTS graph_communities (
  id text PRIMARY KEY,
  level integer NOT NULL,
  parent_id text,
  title text NOT NULL,
  summary text NOT NULL,
  rating real NOT NULL DEFAULT 0,
  rating_explanation text,
  findings jsonb NOT NULL,
  concept_keys jsonb NOT NULL,
  source_ids jsonb NOT NULL,
  size integer NOT NULL,
  content_hash text NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_level_idx ON graph_communities (level);

-- GraphRAG index build runs.
CREATE TABLE IF NOT EXISTS graph_builds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  stats jsonb,
  error text,
  log text
);
