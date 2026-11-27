import { createHash } from "node:crypto";

export type TextChunk = {
  content: string;
  heading?: string;
  headingPath?: string[];
  chunkIndex: number;
  tokenCount: number;
  contentHash: string;
  pageStart?: number;
  pageEnd?: number;
};

/** Character range of each page inside the parsed text (PDF only). */
export type PageSpan = { page: number; start: number; end: number };

export type ChunkOptions = {
  targetChars?: number;
  maxChars?: number;
  overlapChars?: number;
  pages?: PageSpan[];
};

/** Sections shorter than this are folded into the next section instead of standing alone. */
const MIN_SECTION_CHARS = 160;

export function hashContent(text: string) {
  return createHash("sha256").update(text.normalize("NFC")).digest("hex");
}

function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

/** Heading level (1 = outermost) or 0 when the line is body text. */
function headingLevel(line: string): number {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 120) return 0;
  const markdown = /^(#{1,6})\s+\S/.exec(trimmed);
  if (markdown) return markdown[1].length;
  if (/^(phần|part)\s+[\dIVXLC]+\b/i.test(trimmed)) return 1;
  if (/^(chương|chapter)\s+[\dIVXLC]+\b/i.test(trimmed)) return 1;
  if (/^(mục|section)\s+[\dIVXLC]+\b/i.test(trimmed)) return 2;
  if (/^điều\s+\d+/i.test(trimmed)) return 3;
  // Numbered headings ("1. Đặt vấn đề", "2.3 Kiến trúc"): short, capitalised, no colon.
  // Long or colon-bearing numbered lines are list items, not headings.
  const numbered = /^(\d+(?:\.\d+)*)\.?\s+\p{Lu}/u.exec(trimmed);
  if (
    numbered &&
    trimmed.length <= 60 &&
    trimmed.split(/\s+/).length <= 9 &&
    !/[:;,.]/.test(trimmed.slice(numbered[1].length + 1))
  ) {
    return 2 + numbered[1].split(".").length - 1;
  }
  // Short ALL-CAPS line (works for Vietnamese capitals too).
  if (
    trimmed.length <= 80 &&
    /\p{Lu}{3,}/u.test(trimmed) &&
    trimmed === trimmed.toUpperCase() &&
    !/[.;,]$/.test(trimmed)
  ) {
    return 2;
  }
  return 0;
}

/**
 * "Điều 1. Nhân viên làm việc từ 8 giờ…" is an article label followed by its
 * body on the same line. Returns the label to use as heading; the caller keeps
 * the whole line as content so the body is not lost.
 */
function inlineArticle(line: string): string | null {
  const trimmed = line.trim();
  const match = /^((?:điều|article)\s+\d+[a-zđ]?)[.:]?\s+(.+)$/iu.exec(trimmed);
  if (!match) return null;
  const rest = match[2];
  const sentence = /[.;:!?…]$/.test(rest) || rest.split(/\s+/).length > 12;
  return sentence ? match[1] : null;
}

function cleanHeading(line: string) {
  return line.trim().replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "").trim();
}

/** `path`: heading path of the section the text came from (set when sections are merged). */
type Unit = { text: string; start: number; end: number; path?: string[] };
type Section = { path: string[]; units: Unit[] };

/** Split text into sentences, keeping absolute offsets. */
function splitSentences(unit: Unit): Unit[] {
  const parts: Unit[] = [];
  const re = /[^.!?…;\n]+(?:[.!?…;]+|\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(unit.text))) {
    if (!match[0].trim()) {
      if (match[0].length === 0) re.lastIndex++;
      continue;
    }
    parts.push({
      path: unit.path,
      text: match[0].trim(),
      start: unit.start + match.index,
      end: unit.start + match.index + match[0].length,
    });
  }
  return parts.length ? parts : [unit];
}

/** Last resort for a single huge sentence: cut on word boundaries. */
function splitWords(unit: Unit, maxChars: number): Unit[] {
  const out: Unit[] = [];
  let offset = 0;
  while (offset < unit.text.length) {
    let end = Math.min(unit.text.length, offset + maxChars);
    if (end < unit.text.length) {
      const space = unit.text.lastIndexOf(" ", end);
      if (space > offset + maxChars * 0.5) end = space;
    }
    const text = unit.text.slice(offset, end).trim();
    if (text) out.push({ text, path: unit.path, start: unit.start + offset, end: unit.start + end });
    offset = end;
  }
  return out;
}

function toPieces(unit: Unit, maxChars: number): Unit[] {
  if (unit.text.length <= maxChars) return [unit];
  return splitSentences(unit).flatMap((sentence) =>
    sentence.text.length <= maxChars ? [sentence] : splitWords(sentence, maxChars),
  );
}

function parseSections(text: string): Section[] {
  const sections: Section[] = [];
  const stack: { level: number; title: string }[] = [];
  let current: Section = { path: [], units: [] };
  let paragraph: Unit | null = null;

  const flushParagraph = () => {
    if (paragraph?.text.trim()) current.units.push({ ...paragraph, text: paragraph.text.trim() });
    paragraph = null;
  };

  let offset = 0;
  for (const line of text.split("\n")) {
    const lineStart = offset;
    offset += line.length + 1;
    const level = headingLevel(line);

    if (level > 0) {
      flushParagraph();
      if (current.units.length) sections.push(current);
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      const article = inlineArticle(line);
      stack.push({ level, title: article ?? cleanHeading(line) });
      current = { path: stack.map((item) => item.title), units: [] };
      if (article) paragraph = { text: line.trim(), start: lineStart, end: lineStart + line.length };
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    if (paragraph) {
      paragraph.text += `\n${line}`;
      paragraph.end = lineStart + line.length;
    } else {
      paragraph = { text: line, start: lineStart, end: lineStart + line.length };
    }
  }
  flushParagraph();
  if (current.units.length) sections.push(current);
  return sections;
}

function pageRange(pages: PageSpan[] | undefined, start: number, end: number) {
  if (!pages?.length) return {};
  const find = (pos: number) =>
    (pages.find((span) => pos >= span.start && pos < span.end) ??
      (pos < pages[0].start ? pages[0] : pages[pages.length - 1])).page;
  return { pageStart: find(start), pageEnd: find(Math.max(start, end - 1)) };
}

function commonPrefix(paths: string[][]) {
  return paths.reduce((common, path) => {
    let n = 0;
    while (n < common.length && n < path.length && common[n] === path[n]) n++;
    return common.slice(0, n);
  });
}

/** Narrowest heading path shared by every unit of a chunk (falls back to the section path). */
function unitsPath(units: Unit[], fallback: string[]) {
  return commonPrefix(units.map((unit) => unit.path ?? fallback));
}

/** Tail of `units` whose total length stays within `budget` characters. */
function overlapTail(units: Unit[], budget: number): Unit[] {
  if (budget <= 0) return [];
  const tail: Unit[] = [];
  let size = 0;
  for (let i = units.length - 1; i >= 0; i--) {
    const sentences = splitSentences(units[i]);
    for (let j = sentences.length - 1; j >= 0; j--) {
      if (size + sentences[j].text.length > budget) return tail;
      tail.unshift(sentences[j]);
      size += sentences[j].text.length + 1;
    }
  }
  return tail;
}

/**
 * Structure-aware chunking: follows headings, packs paragraphs/sentences up to
 * `targetChars`, never cuts mid-word, overlaps neighbouring chunks within a
 * section, and records the heading path and page range of every chunk.
 */
export function chunkDocument(rawText: string, options: ChunkOptions = {}): TextChunk[] {
  const maxChars = options.maxChars ?? Number(process.env.CHUNK_MAX_CHARS ?? 3500);
  const targetChars = Math.min(
    options.targetChars ?? Number(process.env.CHUNK_TARGET_CHARS ?? 1200),
    maxChars,
  );
  const overlapChars = Math.min(
    options.overlapChars ?? Number(process.env.CHUNK_OVERLAP_CHARS ?? 180),
    Math.floor(targetChars / 3),
  );
  // Same length as the input so offsets stay valid for page mapping.
  const text = rawText.replace(/\r/g, " ").replace(/\f/g, "\n").replace(/ /g, " ");

  const sections = parseSections(text);
  const drafts: { path: string[]; units: Unit[] }[] = [];
  let carry: Section[] = [];

  // Sections folded together keep only their shared heading path; each section's
  // own remaining heading is written inline so nothing is attributed to the wrong heading.
  const merge = (group: Section[]): Section => {
    const path = commonPrefix(group.map((sec) => sec.path));
    const units = group.flatMap((sec) => {
      const label = sec.path.slice(path.length).join(" › ");
      return sec.units.map((unit, i) => ({
        ...unit,
        path: sec.path,
        text: i === 0 && label ? `${label}\n${unit.text}` : unit.text,
      }));
    });
    return { path, units };
  };

  sections.forEach((section, sectionIndex) => {
    const sectionText = section.units.map((u) => u.text).join("\n\n");
    const isLast = sectionIndex === sections.length - 1;

    // Fold tiny sections (e.g. "Mức phạt: 5 triệu") into the next one, keeping their heading inline.
    if (sectionText.length < MIN_SECTION_CHARS && !isLast) {
      carry.push(section);
      return;
    }

    const merged = carry.length ? merge([...carry, section]) : section;
    carry = [];
    const pieces = merged.units.flatMap((unit) => toPieces(unit, targetChars));

    let buffer: Unit[] = [];
    let size = 0;
    let fresh = 0; // pieces in the buffer that are not overlap
    const emit = () => {
      if (fresh > 0) drafts.push({ path: merged.path, units: buffer });
      const tail = overlapTail(buffer, overlapChars);
      buffer = tail;
      size = tail.reduce((sum, unit) => sum + unit.text.length + 1, 0);
      fresh = 0;
    };

    for (const piece of pieces) {
      if (fresh > 0 && size + piece.text.length > targetChars) emit();
      buffer.push(piece);
      size += piece.text.length + 2;
      fresh++;
    }
    if (fresh > 0) drafts.push({ path: merged.path, units: buffer });
  });

  if (carry.length) drafts.push(merge(carry));

  return drafts
    .map((draft) => ({ ...draft, path: unitsPath(draft.units, draft.path) }))
    .map((draft) => {
      const body = draft.units.map((unit) => unit.text).join("\n\n").trim();
      const content = draft.path.length ? `${draft.path.join(" › ")}\n\n${body}` : body;
      return {
        content: content.slice(0, maxChars + 400),
        body,
        path: draft.path,
        start: Math.min(...draft.units.map((u) => u.start)),
        end: Math.max(...draft.units.map((u) => u.end)),
      };
    })
    .filter((draft) => draft.body.length >= 15)
    .map((draft, chunkIndex) => ({
      content: draft.content,
      heading: draft.path[draft.path.length - 1],
      headingPath: draft.path.length ? draft.path : undefined,
      chunkIndex,
      tokenCount: estimateTokens(draft.content),
      contentHash: hashContent(draft.content),
      ...pageRange(options.pages, draft.start, draft.end),
    }));
}

/** @deprecated Use chunkDocument. */
export function chunkByHeading(text: string) {
  return chunkDocument(text);
}
