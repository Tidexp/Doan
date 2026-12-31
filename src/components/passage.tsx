import { Fragment } from "react";
import type { MarkedBlock } from "@/lib/quotes";

const LOOK = {
  chapter: "mt-9 text-center font-bold first:mt-0",
  heading: "mt-6 font-bold first:mt-0",
  text: "mt-2.5 first:mt-0",
};

/** The id of the n-th highlighted place, to scroll to it. */
export const placeId = (number: number) => `place-${number}`;

/** The id of a line of the passage `id`. */
export const lineId = (id: string, line: number) => `${id}-${line}`;

/** Text of a document as it stands on paper, with some places highlighted. `id`: to scroll to its lines. */
export function Passage({ id, blocks, current }: { id?: string; blocks: MarkedBlock[]; current?: number }) {
  return blocks.map(({ kind, text, ranges, first }, i) => (
    <p key={i} id={id && lineId(id, i)} className={`scroll-mt-24 wrap-break-word ${LOOK[kind]}`}>
      {ranges.map(([start, end], j) => (
        <Fragment key={start}>
          {text.slice(ranges[j - 1]?.[1] ?? 0, start)}
          <mark id={placeId(first + j)} aria-current={first + j === current || undefined}>
            {text.slice(start, end)}
          </mark>
        </Fragment>
      ))}
      {text.slice(ranges.at(-1)?.[1] ?? 0)}
    </p>
  ));
}
