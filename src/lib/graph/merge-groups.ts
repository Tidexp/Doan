/**
 * Turn groups of names for the same thing into merges that can run in any
 * order: every item is folded at most once, into an item that itself stays (the
 * heaviest of its group; of two equals the one with accents, "quỹ" before "quy").
 * Groups may overlap: A=B and B=C mean A=B=C, whereas running "B into A" and
 * "C into B" one after the other finds no B any more.
 */
export function mergePairs(groups: string[][], weight: (key: string) => number) {
  const parent = new Map<string, string>();
  const root = (key: string): string => {
    const up = parent.get(key);
    if (up === undefined || up === key) return key;
    const top = root(up);
    parent.set(key, top);
    return top;
  };
  for (const [first, ...rest] of groups) {
    for (const key of rest) parent.set(root(key), root(first));
  }

  const merged = new Map<string, string[]>();
  for (const key of new Set(groups.flat())) merged.set(root(key), [...(merged.get(root(key)) ?? []), key]);
  return [...merged.values()].flatMap((keys) => {
    const [into, ...rest] = keys.sort((a, b) => weight(b) - weight(a) || b.localeCompare(a, "vi"));
    return rest.map((from) => ({ from, into }));
  });
}
