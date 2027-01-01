import type { ReactNode } from "react";
import { splitTables } from "@/lib/markdown-tables";

export type Citation = {
  referenceNumber?: number;
  sourceId: string;
  chunkId: string;
  title: string;
  snippet: string;
  pageStart?: number;
  pageEnd?: number;
};

type Marks = {
  citations: Citation[];
  activeRef?: number;
  onCite: (citation: Citation) => void;
};

/** The clickable numbers of a marker, [#2] or [#1, #3], kept on one line with the word before it. */
function CitationMarks({ part, citations, activeRef, onCite }: Marks & { part: string }) {
  const [word, marker, stop] = part.split(/(\[#[^\]]*\])/);
  const numbers = [...marker.matchAll(/\d+/g)].map((match) => Number(match[0]));
  return (
    <span className="whitespace-nowrap">
      {word.trimEnd()}
      {numbers.map((number) => {
        const citation = citations.find((c) => c.referenceNumber === number);
        if (!citation) {
          return (
            <span key={number} className="mx-0.5 align-super text-xs text-(--text-tertiary)">
              {number}
            </span>
          );
        }
        return (
          <button
            key={number}
            type="button"
            onClick={() => onCite(citation)}
            title={`${citation.title}\n\n${citation.snippet}`}
            aria-label={`Căn cứ ${number}: ${citation.title}`}
            aria-pressed={activeRef === number}
            className="cite"
          >
            {number}
          </button>
        );
      })}
      {stop}
    </span>
  );
}

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|(?:[^\s*`[\]]* )?\[#\d+(?:\s*[,;]\s*#?\d+)*\][.,;:)]*)/g;

/** **bold**, `code` and citations, also a citation inside bold text. */
function renderInline(text: string, marks: Marks): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) {
      return (
        <strong key={i} className="font-semibold">
          {renderInline(part.slice(2, -2), marks)}
        </strong>
      );
    }
    if (/^`[^`]+`$/.test(part)) {
      return (
        <code key={i} className="rounded bg-(--surface) px-1 font-mono text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    return i % 2 ? <CitationMarks key={i} part={part} {...marks} /> : part;
  });
}

/** A sentence that reports a contradiction between documents, not one that denies it. */
const reportsConflict = (line: string) =>
  /mâu thuẫn|văn bản nào (đang |còn )?(có )?hiệu lực/i.test(line) && !/không (có |thấy |phát hiện )*mâu thuẫn/i.test(line);

function Line({ line, marks }: { line: string; marks: Marks }) {
  const heading = line.match(/^#{1,6}\s+(.+)$/);
  if (heading) {
    return <p className="pt-2 font-semibold">{renderInline(heading[1].replace(/\*\*/g, ""), marks)}</p>;
  }
  // "- ", "* ", "1. " and "a) " hang in the margin, with the dash that office documents use.
  const item = line.match(/^(\s*)([-*•+]|\d{1,2}[.)]|[a-zđ]\))\s+(.+)$/);
  if (!item) return <p>{renderInline(line, marks)}</p>;
  return (
    <p className="flex gap-2.5" style={{ paddingLeft: `${Math.min(3, item[1].length / 2) * 1.125}rem` }}>
      <span className="shrink-0 tabular-nums">{/^[-*•+]$/.test(item[2]) ? "–" : item[2]}</span>
      <span className="min-w-0">{renderInline(item[3], marks)}</span>
    </p>
  );
}

function RunningText({ text, marks }: { text: string; marks: Marks }) {
  // Lines that report a contradiction stand together in one box.
  const parts: Array<{ conflict: boolean; lines: string[] }> = [];
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const conflict = reportsConflict(line);
    const last = parts.at(-1);
    if (last && last.conflict === conflict) last.lines.push(line);
    else parts.push({ conflict, lines: [line] });
  }
  return parts.map(({ conflict, lines }, i) => {
    const content = lines.map((line, j) => <Line key={j} line={line} marks={marks} />);
    return conflict ? (
      <div key={i} role="note" className="stamp-note space-y-2">
        <p className="text-sm font-bold text-(--danger)">Văn bản mâu thuẫn, cần đối chiếu</p>
        {content}
      </div>
    ) : (
      <div key={i} className="space-y-2">
        {content}
      </div>
    );
  });
}

/** An answer of the model: the Markdown it uses, with clickable [#n] markers. */
export function AnswerText({ content, ...marks }: Marks & { content: string }) {
  return (
    <div className="space-y-4 text-base leading-7">
      {splitTables(content).map((block, i) =>
        "text" in block ? (
          <RunningText key={i} text={block.text} marks={marks} />
        ) : (
          <div key={i} className="overflow-x-auto">
            <table className="register text-[15px] leading-6">
              <thead>
                <tr>
                  {block.header.map((cell, column) => (
                    <th key={column}>{renderInline(cell, marks)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, column) => (
                      <td key={column} className={`min-w-24 whitespace-pre-wrap ${column ? "" : "font-medium"}`}>
                        {renderInline(cell, marks)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ),
      )}
    </div>
  );
}
