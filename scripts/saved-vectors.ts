/**
 * Vectors made earlier, kept in eval/vectors.jsonl (not in git), so that an
 * evaluation run again, or a run that goes on after a cut, costs no quota: the
 * free tier embeds 1,000 texts a day. One line each: k = model and text hashed,
 * v = the numbers as base64 of float32, which is what Postgres stores.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

export function savedVectors(model: string, file = path.join(process.cwd(), "eval", "vectors.jsonl")) {
  const vectors = new Map<string, string>();
  const keyOf = (text: string) => createHash("sha256").update(`${model}\n${text}`).digest("hex").slice(0, 32);
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    try {
      const { k, v } = JSON.parse(line) as { k: string; v: string };
      vectors.set(k, v);
    } catch {
      // the empty last line, or one that was cut off while it was written
    }
  }
  return {
    get(text: string) {
      const saved = vectors.get(keyOf(text));
      if (saved) return Array.from(new Float32Array(new Uint8Array(Buffer.from(saved, "base64")).buffer));
    },
    add(text: string, vector: number[]) {
      const [k, v] = [keyOf(text), Buffer.from(new Float32Array(vector).buffer).toString("base64")];
      vectors.set(k, v);
      appendFileSync(file, `${JSON.stringify({ k, v })}\n`);
    },
  };
}
