import pLimit from "p-limit";
import { env } from "@/lib/env";
import { extractModel, parseJsonObject } from "@/lib/llm/gemini";

export type ExtractedEntity = {
  label: string;
  canonicalLabel: string;
  type: string;
};

export type ExtractedRelation = {
  from: string;
  to: string;
  predicate: string;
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

const EMPTY: ExtractionResult = {
  entities: [],
  relations: [],
  conflicts: [],
  facts: [],
};

export async function extractGraphFromChunk(
  content: string,
): Promise<ExtractionResult> {
  const prompt = `Extract entities and relations from the enterprise document chunk.
Return JSON only:
{
  "entities": [{"label":"...", "type":"PERSON|ORG|POLICY|CONCEPT|SYSTEM|PLACE|OTHER"}],
  "relations": [{"from":"entity label", "to":"entity label", "predicate":"short verb phrase"}],
  "conflicts": [{"left":"specific claim or value from text", "right":"contradicting claim or value from text", "reason":"brief explanation"}],
  "facts": [{"subject":"what the rule/figure is about", "attribute":"which property", "value":"the stated value"}]
}
Rules:
- Max 15 entities.
- Prefer domain terms, policies, systems, people, departments.
- Relations must use entity labels that appear in entities.
- For conflicts: extract the EXACT contradicting statements or values as they appear in the text. Do not leave them null.
- Example conflict: {"left":"Mã SV: 20110001", "right":"Mã SV: 20110002", "reason":"Mâu thuẫn về mã sinh viên"}
- Facts: max 15 concrete, checkable statements (numbers, durations, dates, amounts, thresholds, owners, deadlines, yes/no rules).
  Use short, generic subject and attribute names in the document's language so the same fact in another document gets the same names.
  Example: {"subject":"nghỉ phép năm","attribute":"số ngày","value":"12 ngày làm việc"}, {"subject":"phiếu xuất kho","attribute":"người phê duyệt","value":"trưởng bộ phận"}.
  Skip vague statements.

Chunk:
"""${content.slice(0, 6000)}"""`;

  const result = await extractModel().generateContent(prompt);
  const text = result.response.text();
  const parsed = parseJsonObject<{
    entities?: Array<{ label?: string; type?: string }>;
    relations?: Array<{ from?: string; to?: string; predicate?: string }>;
    conflicts?: Array<{ left?: string; right?: string; reason?: string }>;
    facts?: Array<{ subject?: string; attribute?: string; value?: string }>;
  }>(text);

  const entities = (parsed.entities ?? [])
    .slice(0, 15)
    .map((e) => {
      const label = (e.label ?? "").trim();
      return {
        label,
        canonicalLabel: canonicalize(label),
        type: (e.type ?? "OTHER").toUpperCase(),
      };
    })
    .filter((e) => e.canonicalLabel.length > 1);

  const known = new Set(entities.map((e) => e.canonicalLabel));
  const relations = (parsed.relations ?? [])
    .map((r) => ({
      from: canonicalize(r.from ?? ""),
      to: canonicalize(r.to ?? ""),
      predicate: (r.predicate ?? "related_to").trim().toLowerCase(),
    }))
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
    }))
    .filter((f) => f.subjectKey && f.attributeKey && f.valueKey);

  return { entities, relations, conflicts, facts };
}

export async function extractMany(
  contents: string[],
): Promise<ExtractionResult[]> {
  const limit = pLimit(env().EXTRACT_CONCURRENCY);
  return Promise.all(
    contents.map((content) => limit(() => extractGraphFromChunk(content))),
  );
}

export { EMPTY as emptyExtraction };
