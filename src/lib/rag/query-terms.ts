// Vietnamese function words and question words that carry no search signal.
const STOPWORDS = new Set(
  `là gì của và có cho các những được trong với về này đó thì như nào không theo khi
  ai đâu sao bao nhiêu mấy bị đã đang sẽ rằng nếu mà hay hoặc cũng vẫn còn rất
  nhé ạ ơi vậy thế gồm tôi bạn chúng ta mình em anh chị hãy xin vui lòng cho biết
  nêu tóm tắt liệt kê giải thích trình bày một hai the a an of to in for on is are what how`
    .split(/\s+/)
    .filter(Boolean),
);

function tokenize(text: string) {
  return (text.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => word.length > 1 || /\d/.test(word),
  );
}

export type SearchTerms = {
  /** Content words, in order. */
  words: string[];
  /** Adjacent word pairs/triples — Vietnamese compounds ("nghỉ phép", "bảo hiểm xã hội"). */
  phrases: string[];
  /** Postgres to_tsquery expression (OR of words, boosted adjacent phrases). */
  tsQuery: string;
};

export function extractSearchTerms(text: string): SearchTerms {
  const tokens = tokenize(text);
  const words = [...new Set(tokens.filter((word) => !STOPWORDS.has(word)))].slice(0, 16);

  // Build phrases from runs of consecutive content words.
  const phrases = new Set<string>();
  let run: string[] = [];
  const flush = () => {
    for (let size = 3; size >= 2; size--) {
      for (let i = 0; i + size <= run.length; i++) {
        phrases.add(run.slice(i, i + size).join(" "));
      }
    }
    run = [];
  };
  for (const token of tokens) {
    if (STOPWORDS.has(token)) flush();
    else run.push(token);
  }
  flush();

  const phraseList = [...phrases].slice(0, 10);
  const parts = [
    ...phraseList.map((phrase) => `(${phrase.split(" ").join(" <-> ")})`),
    ...words,
  ];
  return { words, phrases: phraseList, tsQuery: parts.join(" | ") };
}
