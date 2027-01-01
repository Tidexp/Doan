// Shared by server and client: no Node-only imports here.

type HeadingMeta = { heading?: string | null; headingPath?: string[] | null };

function pathOf(meta: HeadingMeta) {
  if (meta.headingPath?.length) return meta.headingPath;
  return meta.heading ? [meta.heading] : [];
}

/** The heading line chunkDocument prepends to a chunk's text ("Chương 1 › Điều 3\n\n"). */
export function chunkPrefix(meta: HeadingMeta) {
  const path = pathOf(meta);
  return path.length ? `${path.join(" › ")}\n\n` : "";
}

/** Chunk text without its heading line, as shown in the editor. */
export function chunkBody(content: string, meta: HeadingMeta) {
  const prefix = chunkPrefix(meta);
  return prefix && content.startsWith(prefix) ? content.slice(prefix.length) : content;
}

/** All headings in a chunk: its path, and the one above each short section that chunkDocument put into it. */
export function chunkHeadings(content: string, meta: HeadingMeta) {
  const sections = chunkBody(content, meta).split("\n\n").filter((part) => part.includes("\n"));
  return [...pathOf(meta), ...sections.map((part) => part.slice(0, part.indexOf("\n")))];
}

/** Heading path after the user renames the innermost heading (empty name drops it). */
export function renameHeading(meta: HeadingMeta, heading: string) {
  const parents = pathOf(meta).slice(0, -1);
  return heading ? [...parents, heading] : parents;
}
