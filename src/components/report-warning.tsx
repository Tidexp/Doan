"use client";

import Link from "next/link";
import { useState } from "react";
import { Flag, LoaderCircle } from "lucide-react";

/**
 * Employees see conflict / duplicate warnings but do not decide them: they can
 * report one as wrong (with an optional reason) for a reviewer to look at.
 * Reviewers get a link to the quality page instead.
 */
export function ReportWarning({
  kind,
  itemKey,
  reported,
  canReview,
  onChange,
}: {
  kind: "conflict" | "duplicate";
  itemKey: string;
  reported: boolean;
  canReview: boolean;
  onChange: (reported: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (canReview) {
    return (
      <Link href={`/admin/quality?q=${encodeURIComponent(itemKey)}`} className="text-xs font-medium text-(--accent) hover:underline">
        Xử lý trong Chất lượng dữ liệu
      </Link>
    );
  }

  async function send() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/quality/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, key: itemKey, message: message || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Không gửi được báo cáo.");
      setOpen(false);
      onChange(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không gửi được báo cáo.");
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    setBusy(true);
    try {
      await fetch(`/api/quality/report?key=${encodeURIComponent(itemKey)}`, { method: "DELETE" });
      onChange(false);
    } finally {
      setBusy(false);
    }
  }

  if (reported) {
    return (
      <p className="text-xs text-(--muted)">
        <Flag size={12} className="mr-1 inline text-(--warning)" />
        Bạn đã báo cáo cảnh báo này, đang chờ quản lý xem xét ·{" "}
        <button type="button" disabled={busy} onClick={withdraw} className="font-medium text-(--accent) hover:underline">
          Rút lại
        </button>
      </p>
    );
  }

  return open ? (
    <div className="mt-1 space-y-1.5">
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={2}
        maxLength={1000}
        placeholder="Vì sao cảnh báo này sai? (không bắt buộc) Ví dụ: hai văn bản áp dụng cho hai chi nhánh khác nhau."
        aria-label="Lý do báo cáo"
        className="w-full rounded-lg border border-(--line) bg-(--input-bg) px-2.5 py-1.5 text-xs"
      />
      {error ? <p className="text-xs text-(--danger)">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={send}
          className="inline-flex items-center gap-1 rounded-lg bg-(--accent) px-2.5 py-1 text-xs font-semibold text-(--accent-fg) disabled:opacity-50"
        >
          {busy ? <LoaderCircle size={12} className="animate-spin" /> : <Flag size={12} />} Gửi báo cáo
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2.5 py-1 text-xs text-(--muted) hover:bg-(--hover-bg)">
          Huỷ
        </button>
      </div>
    </div>
  ) : (
    <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-xs font-medium text-(--muted) hover:text-(--accent)">
      <Flag size={12} /> Báo cáo cảnh báo sai
    </button>
  );
}
