"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import type { BoxFile } from "@/lib/library";
import { useFileStyle } from "./file-colours";

/** The library as a shelf of box files, a fuller one being thicker. Each opens the library, or filters it with `onSelect`. */
export function Shelf({
  files,
  selected,
  onSelect,
}: {
  files: BoxFile[];
  selected?: string | null;
  onSelect?: (key: string) => void;
}) {
  const fileStyle = useFileStyle();
  return (
    <ul className="shelf" aria-label="Kệ hồ sơ">
      {files.map((file) => {
        const style = {
          ...fileStyle(file.departmentId),
          "--thick": `${Math.min(10, 6 + file.count * 0.09).toFixed(2)}rem`,
        } as CSSProperties;
        const spine = (
          <>
            <span className="box-file-label">
              {file.label}
              <small>{file.count} văn bản</small>
            </span>
            <span aria-hidden className="box-file-ring" />
          </>
        );
        return (
          <li key={file.key}>
            {onSelect ? (
              <button
                type="button"
                className="box-file"
                style={style}
                aria-pressed={selected === file.key}
                onClick={() => onSelect(file.key)}
              >
                {spine}
              </button>
            ) : (
              <Link href={`/documents?file=${encodeURIComponent(file.key)}`} className="box-file" style={style}>
                {spine}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
