"use client";

import { splitTitle } from "@/lib/library";
import { cn } from "@/lib/utils";
import { useFileStyle } from "./file-colours";

/** The colour of a department's file, in front of a name. */
export function FileMark({ departmentId, className }: { departmentId?: string | null; className?: string }) {
  const fileStyle = useFileStyle();
  return <span aria-hidden className={cn("file-mark", className)} style={fileStyle(departmentId)} />;
}

/** A document's name, with its version as a label: often the only difference between two titles. */
export function DocTitle({
  title,
  departmentId,
  className,
}: {
  title: string;
  departmentId?: string | null;
  className?: string;
}) {
  const { name, unit } = splitTitle(title);
  return (
    <span className={cn("flex min-w-0 items-start gap-2", className)}>
      <FileMark departmentId={departmentId} className="mt-[0.16em]" />
      <span className="min-w-0 wrap-break-word">
        {name}
        {unit ? <span className="unit-tag ml-2">{unit}</span> : null}
      </span>
    </span>
  );
}
