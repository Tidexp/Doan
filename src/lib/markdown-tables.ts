/** A piece of an answer: running text, or a Markdown table. */
export type AnswerBlock = { text: string } | { header: string[]; rows: string[][] };

const isRow = (line: string) => /^\s*\|.*\S/.test(line);
const isRule = (line: string) => /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?$/.test(line);

/** Cells of "| a | b |". A bar inside a cell is written \|. */
function cellsOf(line: string) {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, "|").replace(/<br\s*\/?>/gi, "\n"));
}

/**
 * Takes the tables out of an answer. A table starts with a row and a line of
 * dashes, so while the answer is still coming in the first row is text for a
 * moment. Every row gets as many cells as the header.
 */
export function splitTables(answer: string): AnswerBlock[] {
  const lines = answer.split("\n");
  const blocks: AnswerBlock[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join("\n").replace(/^\n+|\n+$/g, "");
    if (joined) blocks.push({ text: joined });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    if (!isRow(lines[i]) || !isRule(lines[i + 1] ?? "")) {
      text.push(lines[i]);
      continue;
    }
    flush();
    const header = cellsOf(lines[i]);
    const rows: string[][] = [];
    for (i += 2; i < lines.length && isRow(lines[i]); i++) {
      const cells = cellsOf(lines[i]);
      rows.push(header.map((_, column) => cells[column] ?? ""));
    }
    i--;
    blocks.push({ header, rows });
  }
  flush();
  return blocks;
}
