/** What a question asks for, read from its wording: no model call, and the same every time. */

const bare = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");
/** Written without accents, a question ("quy dinh cong tac phi") or a title ("QUY_CHE_CONG_TAC_PHI") is compared without them. */
export const typedBare = (text: string) => bare(text) === text.normalize("NFC");

const barePatterns = new Map<RegExp, RegExp>();
/** The pattern for this question: without accents if it was typed so. */
function patternFor(question: string, pattern: RegExp) {
  if (!typedBare(question)) return pattern;
  if (!barePatterns.has(pattern)) barePatterns.set(pattern, new RegExp(bare(pattern.source), pattern.flags));
  return barePatterns.get(pattern)!;
}
export const fits = (question: string, pattern: RegExp) => patternFor(question, pattern).test(question.normalize("NFC").toLowerCase());

/** Comparisons, lists and summaries: the answer is spread over many passages. */
const SEVERAL = new RegExp(
  [
    "so sánh|so với|đối chiếu|khác (nhau|gì|biệt)|có gì khác|khác .+ (thế nào|ra sao|điểm nào|chỗ nào|gì)|giống (nhau|gì)|thay đổi|điểm mới",
    "liệt kê|danh sách|bảng|tổng hợp|tóm tắt|lần lượt|tất cả|toàn bộ|gồm (những|các)|những .+ (gì|nào)",
    "(^|\\s)(từng|mỗi|các|những|ba|hai|bốn|năm) (chi nhánh|công ty|đơn vị|phòng|bộ phận|nơi|quy định|quy trình|quy chế|chính sách|khoản|mức|loại|bước|thời hạn|trường hợp|điều kiện|việc|nhiệm vụ)",
    "phụ trách|chịu trách nhiệm|đảm nhiệm|được giao|giao việc|nhiệm vụ",
  ].join("|"),
);

/**
 * "Chi nhánh thưởng nhiều nhất trả lương ngày nào?": which place it is takes the
 * figures of all of them. "Nhiều nhất mấy ngày" only asks for a limit.
 */
const CHOOSES =
  /(chi nhánh|công ty|đơn vị|phòng|nơi|bên|năm|khoản|loại) (nào .*hơn|.*(?<!(ít|thống|hợp|thứ|cập) )nhất(?! (mấy|bao nhiêu))(\s|[?,.]|$))/;
/**
 * "Đơn vị duyệt mua sắm còn làm gì?", "… có quyền chia sẻ dữ liệu không?": a unit
 * is described, not named, and something else about it is asked. (Without accents
 * "Hà Nội" looks like "nơi", "kiểm kê" like "kiêm" and, above, "cập nhật" like "nhất".)
 */
const THROUGH_ANOTHER =
  /(^|\s)((đơn vị|phòng|ban nào|bộ phận|(?<!hà )nơi|bên|ai) .*(còn|đồng thời|kiêm(?! (kê|tra|soát))) |(đơn vị|bộ phận|(?<!hà )nơi) .*có (quyền|phải|được) .*không)/;

export const asksThroughAnother = (question: string) => fits(question, THROUGH_ANOTHER);
/** First which place or unit is meant, then what holds there. */
export const asksInSteps = (question: string) => fits(question, CHOOSES) || asksThroughAnother(question);
export const asksForSeveral = (question: string) => fits(question, SEVERAL) || asksInSteps(question);

/** Kinds of document, "quy định công tác phí" is what "Quy chế công tác phí" says, and whom all of them are for. */
const KINDS = /quy định|quy chế|quy trình|chính sách|văn bản|tài liệu|công ty|doanh nghiệp|nhân viên|người lao động/g;
/** Words that do not say which document is meant. */
const GENERIC = new Set(
  `là gì của và có cho các những được trong với về này đó thì như nào không theo khi ai đâu sao bao nhiêu mấy bị đã đang
  sẽ rằng nếu mà hay hoặc cũng vẫn còn rất nhé ạ ơi vậy thế gồm tôi bạn chúng ta mình hãy xin vui lòng giúp biết nêu tóm
  tắt liệt kê giải thích trình bày phân tích một hai ba bốn năm so sánh đối chiếu khác giống nhau biệt điểm chỗ nhất hơn
  giữa ở tại từ đến lập bảng danh sách tổng hợp tất cả toàn bộ mọi từng mỗi lần lượt ra thay đổi mới cũ nội dung chi tiết
  đủ đầy sự chính quan trọng trên dưới đây nói ghi viết đọc xem cụ thể`.split(/\s+/),
);
const BARE_GENERIC = new Set([...GENERIC].map(bare));

const wordsOf = (text: string) => text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** " chi nhánh hà nội ", to look for whole words in. */
export const spacedWords = (text: string) => ` ${wordsOf(text).join(" ")} `;
const pairsOf = (words: string[]) => words.slice(1).map((word, i) => `${words[i]} ${word}`);

/**
 * "HCM", "CSKH": the words of a title that begin with these letters. What is
 * short for something is in capitals or has no vowel, as no Vietnamese word has.
 */
export function spellOut(question: string, titles: string[]) {
  const known = new Set(titles.flatMap(wordsOf));
  const shouted = question === question.toUpperCase();
  return question.normalize("NFC").replace(/(?<![\p{L}\p{N}])\p{L}{2,8}(?![\p{L}\p{N}])/gu, (word) => {
    const letters = bare(word).toLowerCase();
    if (known.has(word.toLowerCase()) || (/[aeiouy]/.test(letters) && (shouted || word !== word.toUpperCase()))) return word;
    const phrases = new Map<string, number>();
    // Within a part of the title: "công tác phí – Chi nhánh" is not where "PC" comes from.
    for (const words of titles.flatMap((title) => title.normalize("NFC").split(/[^\p{L}\p{N}.\s]+/u)).map((part) => part.match(/[\p{L}\p{N}]+/gu) ?? [])) {
      const initials = words.map((some) => (some.length > 1 && some === some.toUpperCase() ? bare(some) : bare(some)[0]).toLowerCase());
      for (let from = 0; from < words.length; from++)
        for (let to = from + 2; to <= words.length; to++) {
          const phrase = words.slice(from, to).join(" ");
          if (initials.slice(from, to).join("") === letters) phrases.set(phrase, (phrases.get(phrase) ?? 0) + 1);
        }
    }
    const [phrase = word] = [...phrases].sort((a, b) => b[1] - a[1]).map(([some]) => some);
    return typedBare(question) ? bare(phrase) : phrase;
  });
}

/** Places and companies in a title: "Hà Nội", "An Phát Software", words with a capital side by side. */
const properNames = (title: string) => title.normalize("NFC").match(/(?<!\p{L})\p{Lu}\p{Ll}+(\s+\p{Lu}\p{Ll}+)+/gu) ?? [];

/**
 * Without the documents of other places, when the question names one: what
 * "Phòng Kế toán" does at Đà Nẵng is no answer about Hà Nội. Documents that
 * name no place are for all of them.
 */
export function forPlacesAsked<T extends { title: string }>(question: string, documents: T[]): T[] {
  const [as, asked] = [typedBare(question) ? bare : (text: string) => text, spacedWords(question)];
  const isAsked = (title: string) => properNames(title).some((name) => asked.includes(spacedWords(as(name))));
  if (!documents.some(({ title }) => isAsked(title))) return documents;
  return documents.filter(({ title }) => properNames(title).length === 0 || isAsked(title));
}

export type Names = {
  names: string[];
  /** Those of them that a text contains. */
  saidIn: (text: string) => string[];
};

/**
 * The names in a question about documents and nothing else, as words that stand
 * side by side in a title: "So sánh quy chế công tác phí của ba chi nhánh" gives
 * "công tác", "tác phí" and "chi nhánh". None when it says something that no
 * title does ("lưu trú"): then it asks about a part of the documents, which is
 * for the search to find.
 */
export function namesOfDocuments(question: string, titles: string[]): Names {
  const asIn = (text: string) => (typedBare(question) || typedBare(text) ? bare : (some: string) => some);
  const saidIn = (text: string, names: Iterable<string>) => {
    const [as, words] = [asIn(text), spacedWords(asIn(text)(text))];
    return [...names].filter((name) => words.includes(` ${as(name)} `));
  };
  const generic = typedBare(question) ? BARE_GENERIC : GENERIC;
  const runs: string[][] = [[]];
  for (const word of question.normalize("NFC").toLowerCase().replace(patternFor(question, KINDS), " , ").match(/[\p{L}\p{N}]+|[^\p{L}\p{N}\s]/gu) ?? []) {
    // "nội quy lao động 2024": a year stands alone.
    if (/^\d+$/.test(word)) runs.push([word], []);
    else if (generic.has(word) || !/[\p{L}\p{N}]/u.test(word)) runs.push([]);
    else runs[runs.length - 1].push(word);
  }
  const names = new Set<string>();
  const inTitles = new Set(titles.flatMap((title) => saidIn(title, runs.flatMap((run) => (run.length === 1 ? run : pairsOf(run))))));
  for (const run of runs) {
    const found = (run.length === 1 ? run : pairsOf(run)).filter((name) => inTitles.has(name));
    if (!run.every((word) => found.some((name) => name.split(" ").includes(word)))) return { names: [], saidIn: () => [] };
    found.forEach((name) => names.add(name));
  }
  return { names: [...names], saidIn: (text) => saidIn(text, names) };
}

const hasAll = (names: string[], wanted: string[]) => wanted.every((name) => names.includes(name));
/** Without those that say less than another one: with "chi nhánh hà nội" asked for, not every "chi nhánh". */
function mostSaid(said: string[][]) {
  const kinds = [...new Map(said.map((some) => [some.join(), some])).values()];
  return kinds.filter((some) => some.length > 0 && !kinds.some((other) => other.length > some.length && hasAll(other, some)));
}

/** Documents whose title has most of the names. */
export function documentsMeant<T extends { title: string }>({ saidIn }: Names, documents: T[]): T[] {
  const said = documents.map(({ title }) => saidIn(title));
  const most = mostSaid(said);
  return documents.filter((_, i) => most.some((some) => hasAll(said[i], some)));
}

/** Passages of a document that is still read whole. */
const SHORT = 40;

/**
 * Of the documents named, what to read. Short ones whole; of a long one the part
 * on what its title does not say: "mua sắm" in the staff handbook of An Phát
 * Software. Headings tell which part that is, the text which passages belong to
 * it: a heading cut off by the end of a line has lost its words.
 */
export function partsMeant<T extends { sourceId: string; title: string; content: string }>(
  { names, saidIn }: Names, passages: T[], headingsOf: (passage: T) => string[],
): T[] {
  const documents = new Map<string, T[]>();
  for (const passage of passages) documents.set(passage.sourceId, [...(documents.get(passage.sourceId) ?? []), passage]);
  const parts = [...documents.values()].map((all) => {
    const title = saidIn(all[0].title);
    const headings = all.map((passage) => saidIn(headingsOf(passage).join(" ")).filter((name) => !title.includes(name)));
    // One article is no part: "thay thế nội quy 2024" in the rules of 2025.
    const topics = mostSaid(headings).filter((topic) => headings.filter((some) => hasAll(some, topic)).length > 1);
    if (all.length <= SHORT || topics.length === 0) return { said: title, all };
    return { said: [...title, ...topics.flat()], all: all.filter(({ content }) => topics.some((topic) => hasAll(saidIn(content), topic))) };
  });
  const most = mostSaid(parts.map(({ said }) => names.filter((name) => said.includes(name))));
  return parts.filter(({ said }) => most.some((some) => hasAll(said, some))).flatMap(({ all }) => all);
}
