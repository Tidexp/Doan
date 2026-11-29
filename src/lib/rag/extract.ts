import pLimit from "p-limit";
import { env } from "@/lib/env";
import { extractModel, parseJsonObject } from "@/lib/llm/gemini";

export type ExtractedEntity = {
  label: string;
  canonicalLabel: string;
  type: string;
  /** What the entity is / does in this chunk (GraphRAG entity description). */
  description: string;
};

export type ExtractedRelation = {
  from: string;
  to: string;
  predicate: string;
  /** Why / how the two are related, in this chunk. */
  description: string;
  /** 1-10: how strong / explicit the relationship is (edge weight). */
  strength: number;
};

export type ExtractedConflict = {
  left: string;
  right: string;
  reason: string;
};

/** A checkable statement: "<subject> has <attribute> = <value>" (e.g. nghỉ phép năm / số ngày / 12 ngày). */
export type ExtractedFact = {
  subject: string;
  attribute: string;
  value: string;
  /** Normalised keys used to line facts up across documents. */
  subjectKey: string;
  attributeKey: string;
  valueKey: string;
  /** Words of subject + attribute, sorted: see `topicKey`. */
  topicKey: string;
};

export type ExtractionResult = {
  entities: ExtractedEntity[];
  relations: ExtractedRelation[];
  conflicts: ExtractedConflict[];
  facts: ExtractedFact[];
};

function canonicalize(label: string) {
  return label
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Accent- and case-insensitive key so "Nghỉ phép năm" and "nghi phep nam" line up. */
export function factKey(text: string) {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%]+/gu, " ")
    .trim();
}

/**
 * The LLM splits the same fact differently across documents ("du lịch hằng năm"
 * / "ngân sách" vs "du lịch" / "ngân sách hằng năm"), so exact subject +
 * attribute keys miss it. The sorted set of their words is the same for both.
 */
export function topicKey(subject: string, attribute: string) {
  return [...new Set(factKey(`${subject} ${attribute}`).split(" ").filter(Boolean))].sort().join(" ");
}

const EMPTY: ExtractionResult = {
  entities: [],
  relations: [],
  conflicts: [],
  facts: [],
};

const ITEM_SHAPE = `{
  "entities": [{"label":"...", "type":"PERSON|ORG|POLICY|CONCEPT|SYSTEM|PLACE|OTHER", "description":"one sentence: what it is and what it does in this text"}],
  "relations": [{"from":"entity label", "to":"entity label", "predicate":"short verb phrase", "description":"one sentence: how they are related in this text", "strength": 1-10}],
  "conflicts": [{"left":"specific claim or value from text", "right":"contradicting claim or value from text", "reason":"brief explanation"}],
  "facts": [{"subject":"what the rule/figure is about", "attribute":"which property", "value":"the stated value"}]
}`;

const RULES = `Rules:
- Max 15 entities.
- Prefer domain terms, policies, systems, people, departments.
- Relations must use entity labels that appear in entities. Only relations the text states or clearly implies (who approves, owns, applies to, belongs to, requires, replaces…); no mere co-mention.
- strength: 10 = stated explicitly and central to the text, 5 = stated in passing, 1 = weakly implied.
- Use the most complete, official name for each entity (e.g. "Phòng Công nghệ thông tin", not "phòng CNTT" or "bộ phận này") so the same entity gets the same label across chunks.
- Descriptions are in the document's language, factual, based only on this text.
- For conflicts: extract the EXACT contradicting statements or values as they appear in the text. Do not leave them null.
- Example conflict: {"left":"Mã SV: 20110001", "right":"Mã SV: 20110002", "reason":"Mâu thuẫn về mã sinh viên"}
- Facts: max 15 concrete, checkable statements (numbers, durations, dates, amounts, thresholds, owners, deadlines, yes/no rules).
  Use short, generic subject and attribute names in the document's language so the same fact in another document gets the same names.
  Example: {"subject":"nghỉ phép năm","attribute":"số ngày","value":"12 ngày làm việc"}, {"subject":"phiếu xuất kho","attribute":"người phê duyệt","value":"trưởng bộ phận"}.
  Skip vague statements.`;

type RawExtraction = {
  entities?: Array<{ label?: string; type?: string; description?: string }>;
  relations?: Array<{ from?: string; to?: string; predicate?: string; description?: string; strength?: number | string }>;
  conflicts?: Array<{ left?: string; right?: string; reason?: string }>;
  facts?: Array<{ subject?: string; attribute?: string; value?: string }>;
};

function normalizeExtraction(parsed: RawExtraction): ExtractionResult {
  const entities = (parsed.entities ?? [])
    .slice(0, 15)
    .map((e) => {
      const label = (e.label ?? "").trim();
      return {
        label,
        canonicalLabel: canonicalize(label),
        type: (e.type ?? "OTHER").toUpperCase(),
        description: (e.description ?? "").trim().slice(0, 400),
      };
    })
    .filter((e) => e.canonicalLabel.length > 1);

  const known = new Set(entities.map((e) => e.canonicalLabel));
  const relations = (parsed.relations ?? [])
    .map((r) => {
      const strength = Math.round(Number(r.strength));
      return {
        from: canonicalize(r.from ?? ""),
        to: canonicalize(r.to ?? ""),
        predicate: (r.predicate ?? "related_to").trim().toLowerCase(),
        description: (r.description ?? "").trim().slice(0, 400),
        strength: Number.isFinite(strength) ? Math.min(10, Math.max(1, strength)) : 5,
      };
    })
    .filter((r) => r.from && r.to && r.from !== r.to && known.has(r.from) && known.has(r.to));

  const conflicts = (parsed.conflicts ?? [])
    .map((c) => ({
      left: (c.left ?? "").trim(),
      right: (c.right ?? "").trim(),
      reason: (c.reason ?? "").trim(),
    }))
    .filter((c) => c.left && c.right && c.left !== "null" && c.right !== "null");

  const facts = (parsed.facts ?? [])
    .slice(0, 15)
    .map((f) => ({
      subject: (f.subject ?? "").trim().slice(0, 120),
      attribute: (f.attribute ?? "").trim().slice(0, 120),
      value: (f.value ?? "").trim().slice(0, 300),
    }))
    .filter((f) => f.subject && f.attribute && f.value && f.value !== "null")
    .map((f) => ({
      ...f,
      subjectKey: factKey(f.subject),
      attributeKey: factKey(f.attribute),
      valueKey: factKey(f.value),
      topicKey: topicKey(f.subject, f.attribute),
    }))
    .filter((f) => f.subjectKey && f.attributeKey && f.valueKey);

  return { entities, relations, conflicts, facts };
}

export async function extractGraphFromChunk(content: string): Promise<ExtractionResult> {
  const prompt = `Extract entities and relations from the enterprise document chunk.
Return JSON only:
${ITEM_SHAPE}
${RULES}

Chunk:
"""${content.slice(0, 6000)}"""`;
  const result = await extractModel().generateContent(prompt);
  return normalizeExtraction(parseJsonObject<RawExtraction>(result.response.text()));
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0];

/** Several chunks in one request: one result per chunk, in order. */
async function extractBatch(contents: string[]): Promise<(ExtractionResult | null)[]> {
  const listing = contents
    .map((content, i) => `<chunk i="${i}">\n${content.slice(0, 6000)}\n</chunk>`)
    .join("\n\n");
  const prompt = `Extract entities and relations from EACH of the ${contents.length} enterprise document chunks below, separately.
Return JSON only: {"chunks":[{"i":0, ...}, {"i":1, ...}]} with one item per chunk, where each item has the shape
${ITEM_SHAPE}
${RULES}
- Treat every chunk on its own: relations and facts only from that chunk's text.

${listing}`;
  const result = await extractModel().generateContent(prompt);
  const parsed = parseJsonObject<{ chunks?: Array<RawExtraction & { i?: number }> }>(result.response.text());
  const out: (ExtractionResult | null)[] = contents.map(() => null);
  for (const item of parsed.chunks ?? []) {
    if (typeof item.i === "number" && item.i >= 0 && item.i < contents.length) {
      out[item.i] = normalizeExtraction(item);
    }
  }
  return out;
}

/**
 * Extraction for a whole document: chunks are packed into requests of about
 * EXTRACT_BATCH_CHARS, so a document costs a few LLM calls instead of one per
 * chunk. A chunk missing from a batch answer is retried alone; `null` = failed.
 */
export async function extractMany(
  contents: string[],
): Promise<{ results: (ExtractionResult | null)[]; requests: number }> {
  const { EXTRACT_BATCH_CHARS, EXTRACT_CONCURRENCY } = env();
  const batches: number[][] = [];
  let current: number[] = [];
  let size = 0;
  contents.forEach((content, index) => {
    const length = Math.min(content.length, 6000);
    if (current.length && size + length > EXTRACT_BATCH_CHARS) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(index);
    size += length;
  });
  if (current.length) batches.push(current);

  const results: (ExtractionResult | null)[] = contents.map(() => null);
  let requests = 0;
  const limit = pLimit(EXTRACT_CONCURRENCY);
  await Promise.all(
    batches.map((batch) =>
      limit(async () => {
        let got: (ExtractionResult | null)[] = batch.map(() => null);
        if (batch.length > 1) {
          requests += 1;
          got = await extractBatch(batch.map((i) => contents[i])).catch((error: unknown) => {
            console.warn("Batch extraction failed, retrying chunks one by one:", firstLine(error));
            return batch.map(() => null);
          });
        }
        await Promise.all(
          batch.map(async (chunkIndex, position) => {
            if (!got[position]) requests += 1;
            results[chunkIndex] =
              got[position] ??
              (await extractGraphFromChunk(contents[chunkIndex]).catch((error: unknown) => {
                console.warn("Graph extraction failed for a chunk:", firstLine(error));
                return null;
              }));
          }),
        );
      }),
    ),
  );
  return { results, requests };
}

export { EMPTY as emptyExtraction };
