/**
 * May a finding of a community report be published? Reports are written by an LLM
 * and used as evidence for corpus-wide answers, so a finding is thrown away if it
 * quotes a figure that is not in the passages it cites, or a figure of one branch,
 * company or year without saying whose it is.
 */

/** "390 nghìn" and "390.000", "2 tỷ" and "2.000.000.000" are the same amount. */
const UNITS: Record<string, number> = { nghìn: 1e3, ngàn: 1e3, triệu: 1e6, tỷ: 1e9, tỉ: 1e9 };

/** "1.500.000" = "1,500,000" = 1500000, "0,5" = "0.5": three digits after the mark make it a thousands mark. */
function valueOf(digits: string) {
  return Number(/^\d{1,3}(?:[.,]\d{3})+$/.test(digits) ? digits.replace(/[.,]/g, "") : digits.replace(",", "."));
}

/** Every figure in a text, by value. Digits inside a name or code (P3, CT07) are not figures. */
export function figuresIn(text: string): Map<number, string> {
  const figures = new Map<number, string>();
  const pattern = /(?<![\p{L}\p{N}])(\d+(?:[.,]\d+)*)(?:\s*(nghìn|ngàn|triệu|tỷ|tỉ)(?!\p{L}))?/gu;
  for (const [quoted, digits, unit] of text.normalize("NFC").toLowerCase().matchAll(pattern)) {
    figures.set(valueOf(digits) * (unit ? UNITS[unit] : 1), quoted);
  }
  return figures;
}

/** "TP. Hồ Chí Minh", "Thành phố Hồ Chí Minh" and "Hồ Chí Minh" are one name. */
const wordsOf = (text: string): string[] =>
  text.normalize("NFC").toLowerCase().replace(/thành phố|\btp\b/g, " ").match(/[\p{L}\p{N}]+/gu) ?? [];

const YEAR = /(?<!\d)(?:19|20)\d\d(?!\d)/;

/** "Quy chế công tác phí – Chi nhánh Hà Nội": which document, and which version of it. Without a dash, the year. */
function versionOf(title: string) {
  const plain = title.replace(/\([^)]*\)/g, " ");
  const parts = plain.split(/\s[–—-]\s/);
  const version = parts.length > 1 ? parts.pop()! : (YEAR.exec(plain)?.[0] ?? "");
  return { document: wordsOf(parts.join(" ").replace(version, " ")).join(" "), version: wordsOf(version) };
}

/**
 * For each title, the words that tell this version of the document from the others:
 * "hà nội" if the other branches have that document too, "2025" if there is one of
 * 2024. None for a document that exists once.
 */
export function versionWords(titles: string[]): Map<string, string[]> {
  const versions = new Map<string, string[][]>();
  for (const title of titles) {
    const { document, version } = versionOf(title);
    versions.set(document, [...(versions.get(document) ?? []), version]);
  }
  return new Map(
    titles.map((title) => {
      const { document, version } = versionOf(title);
      const others = versions.get(document)!.filter((other) => other.join(" ") !== version.join(" "));
      const own = others.length ? version.filter((word) => !others.some((other) => other.includes(word))) : [];
      const years = own.filter((word) => YEAR.test(word));
      return [title, years.length ? years : own];
    }),
  );
}

/** `version`: the title's versionWords. */
export type Evidence = { title: string; content: string; version: string[] };

/** Why a finding may not be published; null if its figures are those of the passages it cites. */
export function whyRejected(finding: string, cited: Evidence[]): string | null {
  if (!cited.length) return "không dẫn đoạn nào";
  const known = cited.map((passage) => ({ ...passage, figures: figuresIn(`${passage.title}\n${passage.content}`) }));
  const named = new Set(wordsOf(finding));
  for (const [value, quoted] of figuresIn(finding)) {
    const from = known.filter((passage) => passage.figures.has(value));
    if (!from.length) return `nêu ${quoted} không có trong đoạn được dẫn`;
    // A figure that several versions share needs no owner.
    const [version, ...others] = new Set(from.map((passage) => passage.version.join(" ")));
    if (!others.length && !from[0].version.every((word) => named.has(word))) {
      return `nêu ${quoted} mà không nói đó là số của “${version}” (${from[0].title})`;
    }
  }
  return null;
}

/** The text without the sentences whose figures the passages do not back. */
export function withoutUnsupported(text: string, passages: Evidence[]) {
  return text
    .trim()
    // A new sentence, but not after "TP." or "P."
    .split(/(?<=[.!?])(?<!(?:^|[\s(])\p{Lu}{1,3}\.)\s+(?=\p{Lu})/u)
    .filter((sentence) => !whyRejected(sentence, passages))
    .join(" ");
}
