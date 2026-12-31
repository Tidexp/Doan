import { asc } from "drizzle-orm";
import { db } from "@/lib/db";
import { departments } from "@/lib/db/schema";

const COLOURS = 8;

/** The file colour (--file-n) of each department, by its id. A new department does not change the others. */
export async function departmentColours(): Promise<Record<string, number>> {
  const rows = await db
    .select({ id: departments.id })
    .from(departments)
    .orderBy(asc(departments.createdAt), asc(departments.id));
  return Object.fromEntries(rows.map((row, i) => [row.id, (i % COLOURS) + 1]));
}
