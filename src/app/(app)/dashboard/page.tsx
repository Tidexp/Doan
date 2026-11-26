import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FileText,
  LoaderCircle,
  MessageSquare,
  Upload,
} from "lucide-react";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { requireSession } from "@/lib/auth/guards";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { processingLogs, sources } from "@/lib/db/schema";

const statuses = [
  { key: "processing", label: "Đang vào sổ", icon: LoaderCircle },
  { key: "completed", label: "Sẵn sàng đọc", icon: CheckCircle2 },
  { key: "failed", label: "Kẹt lại", icon: AlertCircle },
] as const;

const statusLabels: Record<string, string> = {
  queued: "Trong hàng đợi",
  processing: "Đang xử lý",
  vector_ready: "Đang tạo chỉ mục",
  graph_ready: "Đang hoàn tất",
  completed: "Sẵn sàng",
  failed: "Thất bại",
};

function statusStyle(status: string) {
  if (status === "completed") {
    return "bg-(--success-light) text-(--success)";
  }
  if (status === "failed") {
    return "bg-(--danger-light) text-(--danger)";
  }
  if (["queued", "processing"].includes(status)) {
    return "bg-(--warning-light) text-(--warning)";
  }
  return "bg-(--info-light) text-(--info)";
}

export default async function DashboardPage() {
  const session = await requireSession();
  const sourceIds = await listAccessibleSourceIds(session.user);

  const [statusRows, recentSources, recentLogs] = sourceIds.length
    ? await Promise.all([
        db
          .select({
            status: sources.status,
            count: sql<number>`count(*)::int`,
          })
          .from(sources)
          .where(inArray(sources.id, sourceIds))
          .groupBy(sources.status),
        db
          .select({
            id: sources.id,
            title: sources.title,
            status: sources.status,
            createdAt: sources.createdAt,
            chunkCount: sources.chunkCount,
          })
          .from(sources)
          .where(inArray(sources.id, sourceIds))
          .orderBy(desc(sources.updatedAt))
          .limit(6),
        db
          .select({
            id: processingLogs.id,
            sourceId: sources.id,
            title: sources.title,
            step: processingLogs.step,
            durationMs: processingLogs.durationMs,
            ok: processingLogs.ok,
            createdAt: processingLogs.createdAt,
          })
          .from(processingLogs)
          .innerJoin(sources, eq(processingLogs.sourceId, sources.id))
          .where(inArray(sources.id, sourceIds))
          .orderBy(desc(processingLogs.createdAt))
          .limit(8),
      ])
    : [[], [], []];

  const counts = new Map(statusRows.map((row) => [row.status, row.count]));
  const total = statusRows.reduce((sum, row) => sum + row.count, 0);
  const active =
    (counts.get("queued") ?? 0) +
    (counts.get("processing") ?? 0) +
    (counts.get("vector_ready") ?? 0) +
    (counts.get("graph_ready") ?? 0);
  const failed = counts.get("failed") ?? 0;
  const completed = counts.get("completed") ?? 0;

  const percent = (value: number) => (total ? Math.round((value / total) * 100) : 0);
  const tiles = [
    {
      label: "Tổng tài liệu",
      value: total,
      note: `${completed} sẵn sàng hỏi đáp`,
      icon: FileText,
      tone: "bg-(--accent-light) text-(--accent)",
    },
    {
      label: statuses[0].label,
      value: active,
      note: active ? "Worker đang chạy" : "Không có việc chờ",
      icon: LoaderCircle,
      tone: "bg-(--warning-light) text-(--warning)",
    },
    {
      label: statuses[1].label,
      value: completed,
      note: `${percent(completed)}% kho tài liệu`,
      icon: CheckCircle2,
      tone: "bg-(--success-light) text-(--success)",
    },
    {
      label: statuses[2].label,
      value: failed,
      note: failed ? "Cần kiểm tra lại" : "Không có lỗi",
      icon: AlertCircle,
      tone: "bg-(--danger-light) text-(--danger)",
    },
  ];

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? "Chào buổi sáng" : hour < 18 ? "Chào buổi chiều" : "Chào buổi tối";

  return (
    <div className="page-pad space-y-6">
      {/* Hero */}
      <section className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-sm text-(--text-secondary)">{greeting},</p>
          <h1 className="display-title mt-1 text-3xl sm:text-4xl">
            {session.user.name ?? "bạn"}
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-(--text-secondary)">
            Tình trạng kho tri thức của bạn hôm nay.
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/chat" className="btn-ghost">
            <MessageSquare size={16} /> Hỏi đáp
          </Link>
          <Link href="/documents" className="btn-primary">
            <Upload size={16} /> Thêm tài liệu
          </Link>
        </div>
      </section>

      {/* Stat tiles */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <div key={tile.label} className="panel p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-(--text-secondary)">{tile.label}</p>
                <span className={`rounded-lg p-1.5 ${tile.tone}`}>
                  <Icon size={15} />
                </span>
              </div>
              <p className="stat-num mt-3">{tile.value}</p>
              <p className="mt-1.5 text-xs text-(--text-tertiary)">{tile.note}</p>
            </div>
          );
        })}
      </section>

      {/* Pipeline bar */}
      {total > 0 && (
        <section className="panel p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between text-xs">
            <span className="font-medium text-(--text-secondary)">Tiến độ xử lý</span>
            <span className="font-mono text-(--text-tertiary)">
              {percent(completed)}% hoàn tất
            </span>
          </div>
          <div className="flex h-2.5 overflow-hidden rounded-full bg-(--hover-bg)">
            <div className="bg-(--success)" style={{ width: `${percent(completed)}%` }} />
            <div className="bg-(--warning)" style={{ width: `${percent(active)}%` }} />
            <div className="bg-(--danger)" style={{ width: `${percent(failed)}%` }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-(--text-secondary)">
            <Legend color="bg-(--success)" label={`Sẵn sàng · ${completed}`} />
            <Legend color="bg-(--warning)" label={`Đang xử lý · ${active}`} />
            <Legend color="bg-(--danger)" label={`Thất bại · ${failed}`} />
          </div>
          {failed > 0 && (
            <Link
              href="/documents"
              className="mt-4 flex items-center justify-between gap-3 rounded-lg bg-(--danger-light) px-3 py-2 text-sm text-(--danger)"
            >
              {failed} tài liệu bị kẹt. Mở danh sách để xem lỗi.
              <ArrowRight size={16} />
            </Link>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="panel overflow-hidden lg:col-span-3">
          <div className="flex items-center justify-between border-b border-(--border) px-5 py-3.5">
            <h2 className="font-semibold">Tài liệu gần đây</h2>
            <Link
              href="/documents"
              className="flex items-center gap-1 text-xs font-medium text-(--accent) hover:underline"
            >
              Tất cả <ArrowRight size={13} />
            </Link>
          </div>
          {recentSources.length ? (
            <ul className="divide-y divide-(--border)">
              {recentSources.map((source) => (
                <li key={source.id}>
                  <Link
                    href={`/documents/${source.id}`}
                    className="flex items-center gap-3 px-5 py-3 transition hover:bg-(--hover-bg)"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-(--accent-light) text-(--accent)">
                      <FileText size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{source.title}</span>
                      <span className="text-xs text-(--text-tertiary)">
                        {source.chunkCount ?? 0} đoạn ·{" "}
                        {new Date(source.createdAt).toLocaleDateString("vi-VN")}
                      </span>
                    </span>
                    <span
                      className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${statusStyle(source.status)}`}
                    >
                      {statusLabels[source.status] ?? source.status}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-5 py-12 text-center">
              <FileText className="mx-auto text-(--text-tertiary)" size={28} />
              <p className="mt-2 text-sm text-(--text-secondary)">Chưa có tài liệu nào.</p>
              <Link href="/documents" className="btn-primary mt-4">
                Tải lên tài liệu đầu tiên
              </Link>
            </div>
          )}
        </section>

        <section className="panel overflow-hidden lg:col-span-2">
          <div className="border-b border-(--border) px-5 py-3.5">
            <h2 className="font-semibold">Nhật ký xử lý</h2>
          </div>
          {recentLogs.length ? (
            <ol className="space-y-0.5 p-3">
              {recentLogs.map((log) => (
                <li key={log.id}>
                  <Link
                    href={`/documents/${log.sourceId}`}
                    className="flex items-start gap-3 rounded-lg px-2 py-2 transition hover:bg-(--hover-bg)"
                  >
                    <span className={`mt-0.5 ${log.ok ? "text-(--success)" : "text-(--danger)"}`}>
                      {log.ok ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{log.title}</p>
                      <p className="text-xs text-(--text-tertiary)">
                        {log.step} · {log.durationMs} ms
                      </p>
                    </div>
                    <time
                      className="shrink-0 font-mono text-[11px] text-(--text-tertiary)"
                      dateTime={log.createdAt.toISOString()}
                    >
                      {new Date(log.createdAt).toLocaleTimeString("vi-VN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </Link>
                </li>
              ))}
            </ol>
          ) : (
            <p className="px-5 py-12 text-center text-sm text-(--text-secondary)">
              Chưa có hoạt động.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-2 w-2 rounded-full ${color}`} />
      {label}
    </span>
  );
}
