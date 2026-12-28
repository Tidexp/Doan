/**
 * Which names may stand for one entity, and how to merge the ones that do.
 *
 * Left to itself the LLM once folded seven departments into "Phòng Pháp chế" and
 * ten systems into one. So names are compared here first: two of them may be
 * merged only if they say the same words, apart from an abbreviation ("CNTT") and
 * words that add nothing ("các", "hiện hành"). A different branch, company,
 * department, job title, year, number or kind of document is a different word,
 * hence a different entity. The price: synonyms in other words ("laptop", "máy
 * tính xách tay") stay two entities, which does far less harm than a wrong merge.
 */

/** Words that add nothing to a name. */
const FILLERS = ["các", "những", "của", "cho", "về", "và", "mức độ", "hiện hành"];
/** What may follow a leading "công ty": the legal form, not the name. */
const LEGAL_FORMS = ["cổ phần", "cp", "trách nhiệm hữu hạn", "tnhh", "một thành viên", "mtv"];

const TONES = /[\u0300\u0301\u0303\u0309\u0323]/g;

/** Accents count, but not where they sit: "hoá" is "hóa". */
function spelled(word: string) {
  const letters = word.normalize("NFD");
  return letters.replace(TONES, "") + (letters.match(TONES) ?? []).join("");
}

const withoutAccents = (word: string) => word.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");
const splitWords = (text: string) => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}%]+/gu) ?? [];

/** The words that tell a name from others, as printed and as compared with or without accents. */
type Reading = { shown: string[]; accented: string[]; plain: string[]; hasAccents: boolean };
const readings = new Map<string, Reading>();

function startsWith(words: string[], phrase: string[]) {
  return phrase.every((word, i) => words[i] === word);
}

const FILLER_WORDS = FILLERS.map(splitWords);
const LEGAL_WORDS = LEGAL_FORMS.map(splitWords);

function read(name: string): Reading {
  const known = readings.get(name);
  if (known) return known;
  let words: string[] = splitWords(name);
  const hasAccents = words.some((word) => withoutAccents(word) !== word);
  // Fillers in a name typed without accents are looked for without accents too.
  const typed = (phrase: string[]) => (hasAccents ? phrase : phrase.map(withoutAccents));

  if (startsWith(words, typed(["công", "ty"]))) {
    let rest = words.slice(2);
    for (;;) {
      const form = LEGAL_WORDS.find((phrase) => startsWith(rest, typed(phrase)));
      if (!form) break;
      rest = rest.slice(form.length);
    }
    if (rest.length) words = rest;
  }
  const kept: string[] = [];
  for (let i = 0; i < words.length; ) {
    const filler = FILLER_WORDS.find((phrase) => startsWith(words.slice(i), typed(phrase)));
    if (filler) i += filler.length;
    else kept.push(words[i++]);
  }

  const reading = { shown: kept, accented: kept.map(spelled), plain: kept.map(withoutAccents), hasAccents };
  if (readings.size > 50_000) readings.clear();
  readings.set(name, reading);
  return reading;
}

/** Positions of the words `list` has more of than `other` (a word used twice counts twice). */
function extra(list: string[], other: string[]) {
  const left = [...other];
  return list.flatMap((word, i) => {
    const at = left.indexOf(word);
    if (at < 0) return [i];
    left.splice(at, 1);
    return [];
  });
}

/** "cntt" for "công nghệ thông tin". Letters only, two or more: "1" is not short for "10". */
function abbreviates(short: string[], long: string[]) {
  const letters = short.join("");
  return short.length < long.length && /^\p{L}{2,}$/u.test(letters) && letters === long.map((word) => word[0]).join("");
}

/** Why two names are different entities; null if they may be the same one. */
export function whyDifferent(a: string, b: string): string | null {
  const [left, right] = [read(a), read(b)];
  // Only a name typed without any accent is compared without: "quý" and "quỹ" are two words.
  const form = left.hasAccents && right.hasAccents ? "accented" : "plain";
  if (!left.shown.length || !right.shown.length) return "tên không có từ nào mang nghĩa riêng";
  const [onlyLeft, onlyRight] = [extra(left[form], right[form]), extra(right[form], left[form])];
  if (!onlyLeft.length && !onlyRight.length) return null;
  const [short, long] = [onlyLeft.map((i) => left.plain[i]), onlyRight.map((i) => right.plain[i])];
  if (abbreviates(short, long) || abbreviates(long, short)) return null;

  const quote = (reading: Reading, at: number[]) => `“${at.map((i) => reading.shown[i]).join(" ")}”`;
  if (!onlyLeft.length) return `chỉ một tên có ${quote(right, onlyRight)}`;
  if (!onlyRight.length) return `chỉ một tên có ${quote(left, onlyLeft)}`;
  if (onlyLeft.length === left.shown.length) return "không có từ nào chung";
  return `${quote(left, onlyLeft)} khác ${quote(right, onlyRight)}`;
}

type Weight = (key: string) => number;
type Rule = (a: string, b: string) => string | null;

/**
 * Every pair the rule lets through. Only names with the same first letter are
 * compared, which a name and its abbreviation share: comparing each with every
 * other one keeps the worker busy for 13 s at 4,000 names.
 */
export function allowedPairs(keys: string[], rule: Rule = whyDifferent): Array<[string, string]> {
  const byInitial = new Map<string, string[]>();
  for (const key of keys) {
    const initial = read(key).plain[0]?.[0] ?? "";
    const group = byInitial.get(initial);
    if (group) group.push(key);
    else byInitial.set(initial, [key]);
  }
  const pairs: Array<[string, string]> = [];
  for (const group of byInitial.values()) {
    group.forEach((a, i) => {
      for (const b of group.slice(i + 1)) if (!rule(a, b)) pairs.push([a, b]);
    });
  }
  return pairs;
}

/**
 * Split keys into parts in which every two may be merged, so that a vague name
 * cannot join two that differ. The heaviest key of a part comes first; of two
 * equals the one with accents ("quỹ" before "quy").
 */
export function compatibleParts(keys: string[], weight: Weight, rule: Rule = whyDifferent): string[][] {
  const parts: string[][] = [];
  for (const key of [...keys].sort((a, b) => weight(b) - weight(a) || b.localeCompare(a, "vi"))) {
    const home = parts.find((part) => part.every((other) => !rule(other, key)));
    if (home) home.push(key);
    else parts.push([key]);
  }
  return parts;
}

export type Merges = {
  pairs: Array<{ from: string; into: string }>;
  /** What was asked for but not done. */
  refused: Array<{ names: string[]; reason: string }>;
};

/**
 * Turn groups of names for the same thing into merges that can run in any
 * order: every item is folded at most once, into an item that itself stays (the
 * heaviest of its group). Groups may overlap: A=B and B=C mean A=B=C, whereas
 * running "B into A" and "C into B" one after the other finds no B any more.
 * The rule has the last word, and a group of more than `limit` is not trusted at all.
 */
export function mergePairs(groups: string[][], weight: Weight, rule: Rule = whyDifferent, limit = Infinity): Merges {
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

  const result: Merges = { pairs: [], refused: [] };
  for (const keys of merged.values()) {
    if (keys.length > limit) {
      result.refused.push({ names: keys, reason: `một nhóm ${keys.length} tên là quá nhiều để tin` });
      continue;
    }
    const [main, ...others] = compatibleParts(keys, weight, rule);
    for (const [into, ...rest] of [main, ...others]) result.pairs.push(...rest.map((from) => ({ from, into })));
    for (const [key] of others) {
      const rival = main.find((other) => rule(other, key))!;
      result.refused.push({ names: [key, rival], reason: rule(rival, key)! });
    }
  }
  return result;
}
