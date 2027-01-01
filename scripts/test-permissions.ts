/**
 * Access-control check for retrieval: `npm run test:permissions`
 *
 * For every active user and every question, runs the real retrieval pipeline
 * with that user's permissions and asserts that no returned chunk (including
 * graph hits and conflict counterparts) comes from a document the user may not
 * read. Also cross-checks listAccessibleSourceIds against canAccessSource.
 * Exits with code 1 on any leak.
 */
import "dotenv/config";
import { readFile } from "node:fs/promises";
import path from "node:path";

const FALLBACK_QUESTIONS = [
  "Tóm tắt nội dung chính",
  "Quy định về nghỉ phép",
  "Mức phạt là bao nhiêu?",
  "So sánh các tài liệu",
  "Công nghệ nào được sử dụng?",
  // Passages that do not come from the search: whole documents, and names in the graph.
  "So sánh quy chế công tác phí của ba chi nhánh.",
  "Liệt kê những việc Phòng Kiểm soát nội bộ phụ trách.",
];

async function main() {
  const { db } = await import("../src/lib/db");
  const { sources, users } = await import("../src/lib/db/schema");
  const { and, eq } = await import("drizzle-orm");
  const { canAccessSource, listAccessibleSourceIds } = await import("../src/lib/auth/permissions");
  const { retrieveContext } = await import("../src/lib/langgraph/router");

  let questions = FALLBACK_QUESTIONS;
  try {
    const cases = JSON.parse(
      await readFile(path.join(process.cwd(), "eval", "questions.json"), "utf8"),
    ) as { question: string }[];
    questions = [...FALLBACK_QUESTIONS, ...cases.slice(0, 5).map((c) => c.question)];
  } catch {
    // eval/questions.json is optional
  }

  const allSources = await db
    .select({ id: sources.id, title: sources.title })
    .from(sources)
    .where(eq(sources.status, "completed"));
  const titleOf = new Map(allSources.map((s) => [s.id, s.title]));
  const people = await db
    .select({ id: users.id, email: users.email, role: users.role, departmentId: users.departmentId })
    .from(users)
    .where(and(eq(users.active, true), eq(users.approvalStatus, "approved")));

  let checks = 0;
  let failures = 0;
  console.log(`${people.length} người dùng · ${allSources.length} tài liệu · ${questions.length} câu hỏi\n`);

  for (const person of people) {
    const accessible = new Set(await listAccessibleSourceIds(person));

    // 1) The list used for retrieval must agree with the per-document check.
    for (const source of allSources) {
      checks++;
      const single = await canAccessSource(person, source.id);
      if (single !== accessible.has(source.id)) {
        failures++;
        console.log(`  ✗ ${person.email}: quyền không nhất quán với "${source.title}"`);
      }
    }

    // 2) Retrieval must never return a chunk outside the accessible set.
    let returned = 0;
    for (const question of questions) {
      const context = await retrieveContext({ question, allowedSourceIds: [...accessible] });
      for (const chunk of context.chunks) {
        checks++;
        returned++;
        if (!accessible.has(chunk.sourceId)) {
          failures++;
          console.log(
            `  ✗ RÒ RỈ ${person.email} ← "${titleOf.get(chunk.sourceId) ?? chunk.sourceId}" (câu: ${question})`,
          );
        }
      }
    }
    console.log(
      `${failures ? "·" : "✓"} ${person.email.padEnd(28)} ${person.role.padEnd(9)} được xem ${String(accessible.size).padStart(2)}/${allSources.length} tài liệu · ${returned} đoạn trả về đều hợp lệ`,
    );
  }

  console.log(`\n${checks} phép kiểm tra · ${failures} lỗi`);
  process.exit(failures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
