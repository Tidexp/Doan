/**
 * Models are told to cite as [#2], but some (the fallback model above all) write
 * [^2], [2], [ѣ2], [+#2], 【2】 or [#1, #3], and the answer then lost its sources. Rewrite
 * those to [#n]. A group with a number that is not one of the `count` passages is
 * something else (a year, a clause) and stays as it is, like a Markdown link.
 * An empty pair of brackets in front of a citation ("[][#2]") is dropped.
 */
export function normalizeCitations(answer: string, count: number) {
  return answer
    .replace(/[[【]([\s#^+ѣ\d,;]+)[\]】](?!\()/g, (mark, inside: string) => {
      const numbers = (inside.match(/\d+/g) ?? []).map(Number);
      return numbers.length && numbers.every((n) => n >= 1 && n <= count)
        ? numbers.map((n) => `[#${n}]`).join("")
        : mark;
    })
    .replace(/\[\](?=\[#\d+\])/g, "");
}
