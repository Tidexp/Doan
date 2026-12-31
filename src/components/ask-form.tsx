"use client";

import Link from "next/link";
import { useRef } from "react";

/** The question box of the home page. The answer opens in Hỏi đáp. */
export function AskForm({ documents, suggestions }: { documents: number; suggestions: string[] }) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <div>
      <form ref={form} action="/chat" className="ask-box">
        <textarea
          name="q"
          rows={2}
          required
          autoFocus
          aria-label="Câu hỏi"
          placeholder="Ví dụ: Phụ cấp lưu trú khi đi công tác là bao nhiêu?"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              form.current?.requestSubmit();
            }
          }}
          className="block w-full resize-none bg-transparent px-4 pt-3.5 text-lg outline-none"
        />
        <div className="flex items-center justify-between gap-3 py-2.5 pl-4 pr-2.5">
          <span className="text-sm text-(--text-secondary)">
            Tìm trong {documents} văn bản bạn được xem
          </span>
          <button className="btn-primary px-6">Hỏi</button>
        </div>
      </form>
      {suggestions.length ? <Suggestions questions={suggestions} /> : null}
    </div>
  );
}

export function Suggestions({ questions, onPick }: { questions: string[]; onPick?: (question: string) => void }) {
  const style = "text-left text-(--accent) underline decoration-(--accent)/35 underline-offset-4 hover:decoration-(--accent)";
  return (
    <ul aria-label="Câu hỏi gợi ý" className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
      {questions.map((question) => (
        <li key={question}>
          {onPick ? (
            <button type="button" onClick={() => onPick(question)} className={style}>
              {question}
            </button>
          ) : (
            <Link href={`/chat?q=${encodeURIComponent(question)}`} className={style}>
              {question}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
