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
      <Link href={`/admin/quality?q=${encodeURIComponent(itemKey)}`} className="text-sm text-(--accent) hover:underline">
        Xử lý ở trang Đối chiếu văn bản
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
      <p className="text-sm text-(--text-secondary)">
        Bạn đã báo cảnh báo này sai, đang chờ quản lý xem.{" "}
        <button type="button" disabled={busy} onClick={withdraw} className="text-(--accent) hover:underline">
          Rút lại
        </button>
      </p>
    );
  }

  return open ? (
    <div className="mt-2 basis-full space-y-2">
      <textarea
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={2}
        maxLength={1000}
        placeholder="Vì sao cảnh báo này sai? (không bắt buộc) Ví dụ: hai văn bản áp dụng cho hai chi nhánh khác nhau."
        aria-label="Lý do báo cáo"
        className="field max-w-2xl text-sm"
      />
      {error ? <p className="text-sm text-(--danger)">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={send}
          className="btn-primary"
        >
          {busy ? <LoaderCircle size={15} className="animate-spin" /> : null} Gửi
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
          Hủy
        </button>
      </div>
    </div>
  ) : (
    <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-sm text-(--accent) hover:underline">
      <Flag size={14} /> Báo cảnh báo này sai
    </button>
  );
}
