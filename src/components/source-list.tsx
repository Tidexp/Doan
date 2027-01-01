"use client";

import { useState } from "react";
import type { Citation } from "./answer-text";
import { DocTitle } from "./doc-title";

/** "Chương I. Quy định chung › Điều 2. Phụ cấp lưu trú", the first line of a passage, gives "Điều 2". */
function clauseOf(citation: Citation) {
  const heading = citation.snippet.split("\n", 1)[0].split(" › ").at(-1) ?? "";
  return heading.match(/^(điều|mục|khoản|phụ lục|chương|phần)\s+[^\s.:]+/i)?.[0] ?? "";
}

const FEW = 6;

/** What an answer is based on: the documents, and for each one the places it was taken from. */
export function SourceList({
  citations,
  activeRef,
  departmentOf,
  onCite,
}: {
  citations: Citation[];
  activeRef?: number;
  departmentOf: (sourceId: string) => string | null | undefined;
  onCite: (citation: Citation) => void;
}) {
  const [all, setAll] = useState(false);
  const bySource = new Map<string, Citation[]>();
  for (const citation of citations) {
    bySource.set(citation.sourceId, [...(bySource.get(citation.sourceId) ?? []), citation]);
  }
  const documents = [...bySource.values()];
  return (
    <section aria-label="Căn cứ của câu trả lời" className="@container">
      <h3 className="border-b border-(--text) pb-1.5 text-sm font-semibold">Căn cứ</h3>
      <ul>
        {(all ? documents : documents.slice(0, FEW)).map((places) => (
          <li
            key={places[0].sourceId}
            className="grid gap-x-4 gap-y-1.5 border-b border-(--border) py-2 @xl:grid-cols-2 @xl:items-center"
          >
            <DocTitle title={places[0].title} departmentId={departmentOf(places[0].sourceId)} />
            <div className="flex flex-wrap gap-1.5 pl-3.5 @xl:pl-0">
              {places.map((citation) => (
                <button
                  key={`${citation.chunkId}-${citation.referenceNumber}`}
                  type="button"
                  onClick={() => onCite(citation)}
                  title={citation.snippet}
                  aria-pressed={activeRef === citation.referenceNumber}
                  className="place"
                >
                  <b>{citation.referenceNumber}</b>
                  {[clauseOf(citation), citation.pageStart ? `trang ${citation.pageStart}` : ""].filter(Boolean).join(", ") ||
                    "Mở văn bản"}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {documents.length > FEW ? (
        <button type="button" onClick={() => setAll(!all)} className="mt-2.5 text-sm text-(--accent) hover:underline">
          {all ? "Thu gọn" : `Xem đủ ${documents.length} văn bản`}
        </button>
      ) : null}
    </section>
  );
}
