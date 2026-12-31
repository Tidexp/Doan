// Shared by server and client: no Node-only imports here.
import { fold } from "./utils";

/** A stretch of a text: from its first character up to, but not including, the second. */
type Range = [start: number, end: number];
/** A line of a document as it is read. */
export type Block = { kind: "chapter" | "heading" | "text"; text: string };
export type MarkedBlock = Block & { ranges: Range[]; first: number };

const NUMBERED = /^(chương|điều|mục|phần|phụ lục)\s+[\dIVXLA-Z]+[.:]/i;
const ITEM = /^([-–•*+]|\d{1,2}[.)]|[a-zđ]\))\s|^\|/;

/** Without the ** and __ of Markdown. */
const plain = (text: string) =>
  text.replace(/(\*\*|__)(?=\S)([^\n]+?)\1/g, "$2").replace(/(^|\s)\*(\S[^*\n]*)\*(?=\s|$)/g, "$1$2");

/**
 * A passage as it is read: "Chương I › Điều 2" is a chapter with a heading under
 * it, and the line breaks of a PDF page, in the middle of sentences, are undone.
 * `title`: the document's, which some files put on top of every heading.
 */
export function blocksOf(content: string, heading?: string | null, title?: string): Block[] {
  const lines = plain(content).split("\n").map((line) => line.trim());
  // Only a page has lines that are all short; a paragraph of a Word file is one long line.
  const isPage = Math.max(...lines.map((line) => line.length)) <= 120;
  const own = heading && plain(heading);
  const blocks: Block[] = [];
  /** The line before this one, while its sentence may go on. */
  let before = "";
  lines.forEach((text, i) => {
    const path = text.split(" › ");
    // The headings of a passage stand on top of it, and above each short section in it.
    const above = i === 0 || (!lines[i - 1] && Boolean(lines[i + 1]));
    if (text && ((path.length > 1 && above) || (i === 0 && text === own) || (NUMBERED.test(text) && text.length <= 120))) {
      path.forEach((part, depth) => {
        const kind = depth < path.length - 1 ? "chapter" : "heading";
        if (kind === "heading" || part !== title) blocks.push({ kind, text: part });
      });
      before = "";
    } else if (!text) {
      // An empty line inside a sentence is where a page ended.
      const next = lines.slice(i).find(Boolean) ?? "";
      if (!/[\p{L}\p{N},]$/u.test(before) || !/^\p{Ll}/u.test(next) || ITEM.test(next)) before = "";
    } else if (before && !ITEM.test(text) && (/^\p{Ll}/u.test(text) || (isPage && before.length >= 70))) {
      blocks[blocks.length - 1].text += ` ${text}`;
      before = text;
    } else {
      blocks.push({ kind: "text", text });
      before = text;
    }
  });
  return blocks;
}

/** The blocks with what `find` finds in them; the places are numbered through, starting `from`. */
export function markBlocks(blocks: Block[], find: (text: string) => Range[], from = 0): MarkedBlock[] {
  let next = from;
  return blocks.map((block) => {
    const ranges = find(block.text);
    const first = next;
    next += ranges.length;
    return { ...block, ranges, first };
  });
}

/** Where the words searched for stand; accents count only if they were typed. */
export function searchRanges(text: string, query: string): Range[] {
  const wanted = query.trim().normalize("NFC").toLowerCase();
  if (!wanted) return [];
  // Letter by letter, so that a place in one text is the same place in the other.
  const there = text.replace(/[^]/g, (letter) => (fold(wanted) === wanted ? fold(letter) : letter.toLowerCase())[0] ?? letter);
  const ranges: Range[] = [];
  for (let at = there.indexOf(wanted); at >= 0; at = there.indexOf(wanted, at + wanted.length)) {
    ranges.push([at, at + wanted.length]);
  }
  return ranges;
}

/** The parts of an answer that rest on source [#n]: from the mark before it, or its table cell, up to its own. */
export function quotedPart(answer: string, reference: number) {
  const parts: string[] = [];
  for (const line of answer.split("\n")) {
    let from = 0;
    for (const marks of line.matchAll(/(?:\[#\d+\]\s*)+/g)) {
      const before = line.slice(from, marks.index);
      from = marks.index + marks[0].length;
      if (!marks[0].includes(`[#${reference}]`)) continue;
      const cell = before.split("|").at(-1)!;
      parts.push(/[\p{L}\p{N}]/u.test(cell) ? cell : line.slice(0, marks.index));
    }
  }
  return parts.join("\n");
}

const WORD = /%|[\p{L}\p{N}]+(?:[.,:/]\d+)*/gu;
const wordsOf = (text: string) =>
  [...text.normalize("NFC").matchAll(WORD)].map((m) => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));

/**
 * Where a passage says what was quoted from it: a figure with its unit ("7 ngày"),
 * a figure of three digits or more, four words in a row, or all there is in a table cell.
 */
export function quotedRanges(passage: string, quoted: string): Range[] {
  const there = wordsOf(passage);
  // "8:30" is "8 giờ 30" in most documents.
  const lines = [quoted, quoted.replace(/\b0?(\d{1,2}):(\d{2})\b/g, "$1 giờ $2")]
    .flatMap((text) => text.split("\n"))
    .map((line) => wordsOf(line).map((w) => w.word));
  const ranges: Range[] = [];
  for (let i = 0; i < there.length; ) {
    let length = 0;
    let whole = false;
    for (const words of lines) {
      for (let j = 0; j < words.length; j++) {
        let n = 0;
        while (i + n < there.length && j + n < words.length && there[i + n].word === words[j + n]) n++;
        if (n > length) [length, whole] = [n, n === words.length];
      }
    }
    const run = there.slice(i, i + length).map((w) => w.word);
    const figure = run.some((word) => /\d/.test(word));
    const clause = run.length === 2 && /^(điều|khoản|mục|chương|năm)$/.test(run[0]);
    const enough = figure
      ? !clause && (whole || run.length > 1 || run[0].replace(/\D/g, "").length >= 3)
      : run.length >= 4 || (whole && run.length > 1);
    if (enough) {
      ranges.push([there[i].start, there[i + length - 1].end]);
      i += length;
    } else i += 1;
  }
  return ranges;
}

/** The sentences of a text that the other one does not have. */
export function ownSentences(text: string, other: string): Range[] {
  const known = fold(other).replace(/\s+/g, " ");
  return [...text.matchAll(/(?:[^.;\n]|[.;](?=\S))+[.;]?/g)].flatMap((m): Range[] => {
    const sentence = m[0].trimStart();
    return sentence.length > 3 && !known.includes(fold(sentence).replace(/\s+/g, " ").trim())
      ? [[m.index + m[0].length - sentence.length, m.index + m[0].length]]
      : [];
  });
}
