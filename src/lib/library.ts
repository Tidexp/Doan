// Shared by server and client: no Node-only imports here.

/** "Quy chế công tác phí – Chi nhánh Hà Nội": the document, and which version of it ("" if there is only one). */
export function splitTitle(title: string): { name: string; unit: string } {
  const [name, ...rest] = title.split(/\s+[–—-]\s+/);
  return { name, unit: rest.join(" – ").replace(/^(chi nhánh|ban hành năm|năm)\s+/i, "") };
}

type Document = { title: string; departmentId?: string | null; departmentName?: string | null };
export type DocumentVersions<T> = { key: string; name: string; versions: Array<{ unit: string; row: T }> };

/** The versions of a document together (its branches, its years), in alphabetical order. */
export function groupVersions<T extends Document>(rows: T[]): DocumentVersions<T>[] {
  const groups = new Map<string, DocumentVersions<T>>();
  for (const row of rows) {
    const { name, unit } = splitTitle(row.title);
    const key = `${row.departmentId ?? ""}|${name.toLocaleLowerCase("vi")}`;
    const group = groups.get(key) ?? { key, name, versions: [] };
    group.versions.push({ unit, row });
    groups.set(key, group);
  }
  for (const group of groups.values()) group.versions.sort((a, b) => a.unit.localeCompare(b.unit, "vi"));
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "vi"));
}

const KINDS = [
  "Quy chế", "Quy định", "Quy trình", "Chính sách", "Nội quy", "Sổ tay", "Hướng dẫn", "Quyết định",
  "Thông báo", "Công văn", "Biểu mẫu", "Hợp đồng", "Kế hoạch", "Báo cáo",
];
const OTHER = "Khác";
const kindOf = (title: string) =>
  KINDS.find((kind) => title.toLocaleLowerCase("vi").startsWith(kind.toLocaleLowerCase("vi"))) ?? OTHER;

export type BoxFile = { key: string; label: string; count: number; departmentId: string | null };

/** The box files on the shelf: one per department, or one per kind of document when there is a single department. */
export function shelve<T extends Document>(rows: T[]): { files: BoxFile[]; fileOf: (row: T) => string } {
  const byDepartment = new Set(rows.map((row) => row.departmentId ?? "")).size > 1;
  const fileOf = (row: T) => (byDepartment ? (row.departmentId ?? OTHER) : kindOf(row.title));
  const files = new Map<string, BoxFile>();
  for (const row of rows) {
    const key = fileOf(row);
    const file = files.get(key) ?? {
      key,
      label: byDepartment ? (row.departmentName ?? "Chưa phân loại") : key,
      count: 0,
      departmentId: row.departmentId ?? null,
    };
    file.count += 1;
    files.set(key, file);
  }
  const last = (file: BoxFile) => Number(file.key === OTHER);
  return {
    files: [...files.values()].sort((a, b) => last(a) - last(b) || a.label.localeCompare(b.label, "vi")),
    fileOf,
  };
}

const lower = (name: string) => name.charAt(0).toLocaleLowerCase("vi") + name.slice(1);

/** A question that sets the versions of a document side by side; "" if there is nothing to compare. */
export function compareQuestion({ name, versions }: DocumentVersions<Document>): string {
  const units = versions.map((version) => version.unit).filter(Boolean);
  if (units.length < 2) return "";
  if (versions.filter(({ row }) => /chi nhánh/i.test(row.title)).length === units.length) {
    return `So sánh ${lower(name)} giữa các chi nhánh`;
  }
  return units.every((unit) => /^\d{4}$/.test(unit))
    ? `So sánh ${lower(name)} năm ${units.join(" và năm ")}`
    : `So sánh ${lower(name)} của ${units.join(", ")}`;
}

/** Questions this library can answer, made from the names in it. */
export function suggestQuestions(titles: string[]): string[] {
  const documents = groupVersions(titles.map((title) => ({ title })));
  const branches = documents.find((d) => compareQuestion(d).endsWith("chi nhánh"));
  const years = documents.find((d) => d !== branches && / năm \d{4}$/.test(compareQuestion(d)));
  const other = documents.findLast((d) => d !== branches && d !== years && d.versions.every((v) => v.unit));
  return [
    branches ? compareQuestion(branches) : "",
    years ? `${years.name} năm ${years.versions.at(-1)!.unit} khác gì so với năm ${years.versions.at(-2)!.unit}?` : "",
    other ? `Tóm tắt ${lower(other.name)} ${other.versions[0].unit}` : "",
  ].filter(Boolean);
}
