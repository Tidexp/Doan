import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  smallint,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export type ChunkMetadata = {
  chunkIndex: number;
  heading?: string;
  /** Parent headings, outermost first, e.g. ["Chương 2", "Điều 5"]. */
  headingPath?: string[];
  pageStart?: number;
  pageEnd?: number;
  tokenCount: number;
  /** sha256 of the chunk content as produced by the chunker. */
  contentHash?: string;
  /** contentHash of the original chunk this manual edit replaced. */
  originalHash?: string;
  indexingStatus?: "pending" | "failed" | "unavailable";
  manuallyEdited?: boolean;
  /** "provider:model" that produced the embedding; vectors from different models are not comparable. */
  embeddingModel?: string;
};

export type RetrievalTrace = {
  searchQuery: string;
  route: string;
  chunks: Array<{ chunkId: string; score: number; reranked?: number }>;
};

export const userRoleEnum = pgEnum("user_role", [
  "admin",
  "manager",
  "employee",
  "guest",
]);

export const userApprovalStatusEnum = pgEnum("user_approval_status", [
  "pending",
  "approved",
  "rejected",
]);

export const sourceStatusEnum = pgEnum("source_status", [
  "queued",
  "processing",
  "vector_ready",
  "graph_ready",
  "completed",
  "failed",
]);

export const departments = pgTable("departments", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: timestamp("email_verified", { withTimezone: true }),
    image: text("image"),
    passwordHash: text("password_hash"),
    role: userRoleEnum("role").notNull().default("employee"),
    active: boolean("active").notNull().default(true),
    approvalStatus: userApprovalStatusEnum("approval_status")
      .notNull()
      .default("approved"),
    departmentId: uuid("department_id").references(() => departments.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("users_department_idx").on(table.departmentId)],
);

export const sources = pgTable(
  "sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    title: text("title").notNull(),
    fileUrl: text("file_url").notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: uuid("uploaded_by")
      .references(() => users.id, { onDelete: "set null" }),
    departmentId: uuid("department_id").references(() => departments.id, {
      onDelete: "set null",
    }),
    status: sourceStatusEnum("status").notNull().default("queued"),
    version: integer("version").notNull().default(1),
    errorMessage: text("error_message"),
    pageCount: integer("page_count"),
    chunkCount: integer("chunk_count"),
    contentHash: text("content_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("sources_status_idx").on(table.status),
    index("sources_department_idx").on(table.departmentId),
    index("sources_content_hash_idx").on(table.contentHash),
  ],
);

export const documentChunks = pgTable(
  "document_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    // Gemini embedding-2 = 3072 dims. Keep this in sync with GEMINI_EMBEDDING_MODEL.
    embedding: vector("embedding", { dimensions: 3072 }),
    metadata: jsonb("metadata").$type<ChunkMetadata>().notNull(),
    // Not read any more: keyword search ranks with src/lib/rag/bm25.ts. Kept so that
    // db:push does not drop it; needs immutable_unaccent() from scripts/rag-upgrade.sql
    // (run `npm run db:rag-upgrade` before db:push).
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`to_tsvector('simple', immutable_unaccent(content))`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("chunks_source_idx").on(table.sourceId),
    index("chunks_search_idx").using("gin", table.searchVector),
    // HNSW caps plain vectors at 2000 dims; halfvec allows up to 4000.
    index("chunks_embedding_halfvec_idx").using(
      "hnsw",
      sql`(${table.embedding}::halfvec(3072)) halfvec_cosine_ops`,
    ),
  ],
);

export const sourcePermissions = pgTable(
  "source_permissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("source_perm_unique").on(table.sourceId, table.departmentId),
  ],
);

export const duplicateFlags = pgTable(
  "duplicate_flags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    leftSourceId: uuid("left_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    rightSourceId: uuid("right_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    leftChunkId: uuid("left_chunk_id").references(() => documentChunks.id, {
      onDelete: "cascade",
    }),
    rightChunkId: uuid("right_chunk_id").references(() => documentChunks.id, {
      onDelete: "cascade",
    }),
    similarity: real("similarity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("dup_left_idx").on(table.leftSourceId),
    index("dup_right_idx").on(table.rightSourceId),
  ],
);

/**
 * Contradicting statements: two facts with the same subject + attribute but a
 * different value (found via the knowledge graph, confirmed by the LLM), or a
 * contradiction stated inside one chunk.
 */
export const conflictFlags = pgTable(
  "conflict_flags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    leftSourceId: uuid("left_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    rightSourceId: uuid("right_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    leftChunkId: uuid("left_chunk_id").references(() => documentChunks.id, {
      onDelete: "cascade",
    }),
    rightChunkId: uuid("right_chunk_id").references(() => documentChunks.id, {
      onDelete: "cascade",
    }),
    subject: text("subject"),
    attribute: text("attribute"),
    leftText: text("left_text").notNull(),
    rightText: text("right_text").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("conflict_left_idx").on(table.leftSourceId),
    index("conflict_right_idx").on(table.rightSourceId),
  ],
);

/**
 * A reviewer's decision on a conflict or a duplicate pair. Keyed by content
 * (documents + the two values), not by flag id: detection deletes and rewrites
 * its flags on every run and reprocess, the decision must outlive that.
 * No row = still open.
 */
export const qualityReviews = pgTable(
  "quality_reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").$type<"conflict" | "duplicate">().notNull(),
    key: text("key").notNull().unique(),
    leftSourceId: uuid("left_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    rightSourceId: uuid("right_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    /** resolved = handled (a side was confirmed or a copy removed); dismissed = not a real issue. */
    status: text("status").$type<"resolved" | "dismissed">().notNull(),
    /** Conflicts: id of the document whose value is correct, when one was chosen. */
    correctSourceId: uuid("correct_source_id").references(() => sources.id, { onDelete: "set null" }),
    note: text("note"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("review_left_idx").on(table.leftSourceId),
    index("review_right_idx").on(table.rightSourceId),
  ],
);

/**
 * An employee flags a conflict / duplicate warning as wrong (or adds context).
 * Employees cannot decide; reports wait in the reviewers' queue and close when
 * the item is reviewed. One report per person per item.
 */
export const qualityReports = pgTable(
  "quality_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").$type<"conflict" | "duplicate">().notNull(),
    key: text("key").notNull(),
    leftSourceId: uuid("left_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    rightSourceId: uuid("right_source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    reportedBy: uuid("reported_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    message: text("message"),
    status: text("status").$type<"open" | "closed">().notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("report_key_user_idx").on(table.key, table.reportedBy),
    index("report_key_idx").on(table.key),
  ],
);

export type CommunityFinding = {
  summary: string;
  explanation: string;
  /** The passages the finding rests on: every figure it quotes is in one of them. */
  chunkIds: string[];
  /** The document of each passage, in the same order (a document can occur more than once). */
  sourceIds: string[];
};

/**
 * GraphRAG community reports: hierarchical Leiden communities of the concept
 * graph, each summarised by the LLM (title, summary, importance, findings).
 * Level 0 = broadest; deeper levels split large communities; -1 = a draft written by
 * a build that was not published.
 */
export const graphCommunities = pgTable(
  "graph_communities",
  {
    id: text("id").primaryKey(),
    level: integer("level").notNull(),
    parentId: text("parent_id"),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    rating: real("rating").notNull().default(0),
    ratingExplanation: text("rating_explanation"),
    findings: jsonb("findings").$type<CommunityFinding[]>().notNull(),
    conceptKeys: jsonb("concept_keys").$type<string[]>().notNull(),
    /** Every document the report was written from: title and summary are only for those who can read them all. */
    sourceIds: jsonb("source_ids").$type<string[]>().notNull(),
    size: integer("size").notNull(),
    /** Members + sources fingerprint: unchanged communities keep their report. */
    contentHash: text("content_hash").notNull(),
    builtAt: timestamp("built_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("community_level_idx").on(table.level)],
);

/** Runs of the GraphRAG index build (admin button / npm run graph:build). */
export const graphBuilds = pgTable("graph_builds", {
  id: uuid("id").defaultRandom().primaryKey(),
  status: text("status").$type<"running" | "done" | "failed">().notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  stats: jsonb("stats").$type<Record<string, unknown>>(),
  error: text("error"),
  log: text("log"),
});

export const processingLogs = pgTable(
  "processing_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceId: uuid("source_id")
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    step: text("step").notNull(),
    durationMs: integer("duration_ms").notNull(),
    ok: boolean("ok").notNull().default(true),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("logs_source_idx").on(table.sourceId)],
);

export const conversations = pgTable("conversations", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("Hội thoại mới"),
  isPinned: boolean("is_pinned").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    citations: jsonb("citations").$type<
      Array<{
        referenceNumber?: number;
        sourceId: string;
        chunkId: string;
        title: string;
        snippet: string;
        pageStart?: number;
        pageEnd?: number;
      }>
    >(),
    retrieval: jsonb("retrieval").$type<RetrievalTrace>(),
    /** 1 = helpful, -1 = not helpful, null = no feedback. */
    feedback: smallint("feedback"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("messages_conversation_idx").on(table.conversationId)],
);

export const usersRelations = relations(users, ({ one, many }) => ({
  department: one(departments, {
    fields: [users.departmentId],
    references: [departments.id],
  }),
  sources: many(sources),
}));

export const sourcesRelations = relations(sources, ({ one, many }) => ({
  uploader: one(users, {
    fields: [sources.uploadedBy],
    references: [users.id],
  }),
  department: one(departments, {
    fields: [sources.departmentId],
    references: [departments.id],
  }),
  chunks: many(documentChunks),
  permissions: many(sourcePermissions),
}));

export const chunksRelations = relations(documentChunks, ({ one }) => ({
  source: one(sources, {
    fields: [documentChunks.sourceId],
    references: [sources.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type Source = typeof sources.$inferSelect;
export type DocumentChunk = typeof documentChunks.$inferSelect;
export type Department = typeof departments.$inferSelect;
