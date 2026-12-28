/** Whether a passage (or an answer) says what a question of an evaluation file expects. */
export type Expected = {
  /** Parts of the title; any of them will do. */
  expectedSources?: string[];
  /** Heading of the clause that answers, where another one could state the same value. */
  expectedClause?: string;
  /** The value; any of them will do. */
  expectedText?: string[];
};

const flat = (text: string) =>
  text.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase().replace(/\s+/g, " ");

/**
 * Accents, case and line breaks (PDFs have them mid-sentence) do not count, but
 * words and numbers are whole: "3 ngày" is not in "13 ngày", nor "29.000" in "29.000.000".
 */
export function states(text: string, value: string) {
  const literal = flat(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![0-9a-z]|[0-9][.,])${literal}(?![0-9a-z]|[.,][0-9])`).test(flat(text));
}

export function isExpected(passage: { title: string; content: string }, wanted: Expected) {
  const anyOf = (values: string[] = [], found: (value: string) => boolean) => values.length === 0 || values.some(found);
  return (
    anyOf(wanted.expectedSources, (title) => flat(passage.title).includes(flat(title))) &&
    (!wanted.expectedClause || states(passage.content, wanted.expectedClause)) &&
    anyOf(wanted.expectedText, (value) => states(passage.content, value))
  );
}
