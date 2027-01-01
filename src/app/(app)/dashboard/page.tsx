import Link from "next/link";
import { count, desc, eq, inArray } from "drizzle-orm";
import { AskForm } from "@/components/ask-form";
import { DocTitle } from "@/components/doc-title";
import { Shelf } from "@/components/shelf";
import { requireSession } from "@/lib/auth/guards";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { conversations, departments, processingLogs, sources, users } from "@/lib/db/schema";
import { shelve, suggestQuestions } from "@/lib/library";
import { listConflicts, listDuplicatePairs, within } from "@/lib/quality";

const day = (date: Date) => date.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });

export default async function HomePage() {
  const session = await requireSession();
  const { id: userId, role } = session.user;
  const isAdmin = role === "admin";
  const reviews = isAdmin || role === "manager";
  const sourceIds = await listAccessibleSourceIds(session.user);
  const accessible = new Set(sourceIds);
  const scope = isAdmin ? undefined : sourceIds;

  const [documents, questions, logs, conflicts, duplicates, [pending]] = await Promise.all([
    sourceIds.length
      ? db
          .select({
            id: sources.id,
            title: sources.title,
            status: sources.status,
            departmentId: sources.departmentId,
            departmentName: departments.name,
            updatedAt: sources.updatedAt,
          })
          .from(sources)
          .leftJoin(departments, eq(departments.id, sources.departmentId))
          .where(inArray(sources.id, sourceIds))
          .orderBy(desc(sources.updatedAt))
      : [],
    db
      .select({ id: conversations.id, title: conversations.title, createdAt: conversations.createdAt })
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.createdAt))
      .limit(5),
    reviews && sourceIds.length
      ? db
          .select({
            id: processingLogs.id,
            sourceId: sources.id,
            title: sources.title,
            departmentId: sources.departmentId,
            step: processingLogs.step,
            durationMs: processingLogs.durationMs,
            ok: processingLogs.ok,
            createdAt: processingLogs.createdAt,
          })
          .from(processingLogs)
          .innerJoin(sources, eq(processingLogs.sourceId, sources.id))
          .where(inArray(sources.id, sourceIds))
          .orderBy(desc(processingLogs.createdAt))
          .limit(12)
      : [],
    reviews ? listConflicts(scope, 500, ["open"]) : [],
    reviews ? listDuplicatePairs(scope, 500, ["open"]) : [],
    isAdmin
      ? db.select({ total: count() }).from(users).where(eq(users.approvalStatus, "pending"))
      : [{ total: 0 }],
  ]);

  const ready = documents.filter((doc) => doc.status === "completed");
  const failed = documents.filter((doc) => doc.status === "failed").length;
  const processing = documents.length - ready.length - failed;
  const visible = <T extends { leftSourceId: string; rightSourceId: string }>(items: T[]) =>
    items.filter((item) => within(accessible, item)).length;

  const tasks = [
    { count: pending?.total ?? 0, label: "tài khoản chờ duyệt", href: "/admin" },
    { count: visible(conflicts), label: "chỗ mâu thuẫn chờ đối chiếu", href: "/admin/quality" },
    { count: visible(duplicates), label: "cặp văn bản gần trùng nhau", href: "/admin/quality" },
    { count: failed, label: "tài liệu xử lý lỗi", href: "/documents?status=failed" },
    { count: processing, label: "tài liệu đang xử lý", href: "/documents?status=active" },
  ].filter((task) => task.count > 0);

  return (
    <div className="page-pad">
      <div className="grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <h1 className="display-title mb-5 text-[28px] sm:text-4xl">Bạn cần tra quy định nào?</h1>
          <AskForm documents={ready.length} suggestions={suggestQuestions(ready.map((doc) => doc.title))} />

          <section className="mt-12" aria-labelledby="shelf-title">
            <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4">
              <h2 id="shelf-title" className="text-lg font-semibold">
                Kệ hồ sơ
              </h2>
              <Link href="/documents" className="text-sm text-(--accent) hover:underline">
                Mở toàn bộ {documents.length} văn bản
              </Link>
            </div>
            {documents.length ? (
              <Shelf files={shelve(documents).files} />
            ) : (
              <p className="border-y border-(--border) py-8 text-(--text-secondary)">
                Chưa có văn bản nào bạn được xem.{" "}
                {role === "guest" ? null : (
                  <Link href="/documents" className="text-(--accent) underline underline-offset-4">
                    Tải lên văn bản đầu tiên
                  </Link>
                )}
              </p>
            )}
          </section>
        </div>

        <div className="min-w-0 space-y-10">
          {reviews ? (
            <section aria-labelledby="tasks-title">
              <h2 id="tasks-title" className="border-b-2 border-(--text) pb-2 text-lg font-semibold">
                Việc chờ xử lý
              </h2>
              {tasks.length ? (
                <ul>
                  {tasks.map((task) => (
                    <li key={task.label} className="border-b border-(--border)">
                      <Link href={task.href} className="flex items-baseline gap-3 py-2.5 hover:text-(--accent)">
                        <strong className="w-9 text-right text-xl font-semibold tabular-nums">{task.count}</strong>
                        {task.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-3 text-(--text-secondary)">Không có việc nào đang chờ.</p>
              )}
            </section>
          ) : null}

          <section aria-labelledby="questions-title">
            <h2 id="questions-title" className="border-b-2 border-(--text) pb-2 text-lg font-semibold">
              Câu bạn đã hỏi
            </h2>
            {questions.length ? (
              <ul>
                {questions.map((question) => (
                  <li key={question.id} className="border-b border-(--border)">
                    <Link href={`/chat?conversation=${question.id}`} className="flex gap-4 py-2.5 hover:text-(--accent)">
                      <span className="line-clamp-2 min-w-0 flex-1">{question.title}</span>
                      <time dateTime={question.createdAt.toISOString()} className="shrink-0 text-sm tabular-nums leading-6 text-(--text-tertiary)">
                        {day(question.createdAt).slice(0, 5)}
                      </time>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="py-3 text-(--text-secondary)">Chưa có câu hỏi nào. Câu trả lời sẽ được giữ lại ở đây để bạn xem lại.</p>
            )}
          </section>
        </div>
      </div>

      {documents.length ? (
        <section className="mt-14" aria-labelledby="recent-title">
          <h2 id="recent-title" className="mb-3 text-lg font-semibold">
            Văn bản mới cập nhật
          </h2>
          <table className="register">
            <thead>
              <tr>
                <th>Văn bản</th>
                <th className="hidden sm:table-cell">Phòng ban</th>
                <th className="w-32">Ngày</th>
              </tr>
            </thead>
            <tbody>
              {documents.slice(0, 6).map((doc) => (
                <tr key={doc.id}>
                  <td>
                    <Link href={`/documents/${doc.id}`} className="hover:text-(--accent)">
                      <DocTitle title={doc.title} departmentId={doc.departmentId} />
                    </Link>
                  </td>
                  <td className="hidden sm:table-cell">{doc.departmentName ?? "Chưa phân loại"}</td>
                  <td className="tabular-nums">{day(doc.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {logs.length ? (
        <details className="mt-10">
          <summary className="w-fit text-sm text-(--text-secondary) hover:text-(--text)">Nhật ký xử lý tài liệu</summary>
          <table className="register mt-3 text-sm">
            <thead>
              <tr>
                <th>Tài liệu</th>
                <th>Bước</th>
                <th>Kết quả</th>
                <th className="hidden sm:table-cell">Lúc</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log) => (
                <tr key={log.id}>
                  <td>
                    <Link href={`/documents/${log.sourceId}`} className="hover:text-(--accent)">
                      <DocTitle title={log.title} departmentId={log.departmentId} />
                    </Link>
                  </td>
                  <td>{log.step}</td>
                  <td className={log.ok ? "tabular-nums" : "text-(--danger)"}>
                    {log.ok ? `${(log.durationMs / 1000).toLocaleString("vi-VN", { maximumFractionDigits: 1 })} giây` : "Lỗi"}
                  </td>
                  <td className="hidden tabular-nums sm:table-cell">
                    {log.createdAt.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </div>
  );
}
