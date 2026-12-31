import type { ReactNode } from "react";

/** Two documents side by side, with a sign between them: ≠ if they contradict, ≈ if they repeat each other. */
export function Versus({ sign, left, right }: { sign: "≠" | "≈"; left: ReactNode; right: ReactNode }) {
  return (
    <div className="grid items-stretch md:grid-cols-[minmax(0,1fr)_1.5rem_minmax(0,1fr)]">
      {left}
      <span aria-hidden className={`versus-sign ${sign === "≠" ? "text-(--danger)" : "text-(--warning)"}`}>
        {sign}
      </span>
      {right}
    </div>
  );
}
