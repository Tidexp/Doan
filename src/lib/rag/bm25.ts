/**
 * BM25 keyword ranking, held in memory.
 *
 * Postgres' ts_rank_cd gives "quy định", found in every document, the weight of
 * "lưu trú" and does not see the title: alone it put the right passage in the
 * first six for 22% of 114 questions, this index for all of them. 22,520
 * passages take 1.5 s to index and 20 ms to search.
 */

function foldAccents(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/đ/gi, "d").toLowerCase();
}

/** Syllables and pairs of neighbours ("lưu trú" → luu, tru, luu_tru): most Vietnamese words have two syllables. */
function termsOf(text: string) {
  const syllables = foldAccents(text).match(/[a-z0-9]+/g) ?? [];
  return [...syllables, ...syllables.slice(1).map((syllable, i) => `${syllables[i]}_${syllable}`)];
}

export type KeywordDocument = { id: string; sourceId: string; text: string };

export type KeywordHit = {
  id: string;
  score: number;
  /** Share of the question found in the passage (0–1), a rare word counting for more than a common one. */
  coverage: number;
};

export class Bm25Index {
  /** Term → where it occurs: position in `documents` and number of times, one after the other. */
  private readonly postings = new Map<string, number[]>();
  private readonly lengths: number[] = [];
  private readonly averageLength: number;

  constructor(
    private readonly documents: KeywordDocument[],
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    documents.forEach(({ text }, position) => {
      const terms = termsOf(text);
      this.lengths.push(terms.length);
      const counts = new Map<string, number>();
      for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
      for (const [term, count] of counts) {
        const entries = this.postings.get(term);
        if (entries) entries.push(position, count);
        else this.postings.set(term, [position, count]);
      }
    });
    this.averageLength = this.lengths.reduce((sum, length) => sum + length, 0) / Math.max(1, documents.length);
  }

  /** The passages of the sources in `allowed` that match best, best first. */
  search(question: string, allowed: ReadonlySet<string>, limit: number): KeywordHit[] {
    const found = new Map<number, { score: number; weight: number }>();
    let total = 0;
    for (const term of new Set(termsOf(question))) {
      const entries = this.postings.get(term) ?? [];
      const occursIn = entries.length / 2;
      const weight = Math.log(1 + (this.documents.length - occursIn + 0.5) / (occursIn + 0.5));
      total += weight;
      for (let i = 0; i < entries.length; i += 2) {
        const [position, count] = [entries[i], entries[i + 1]];
        if (!allowed.has(this.documents[position].sourceId)) continue;
        const length = 1 - this.b + (this.b * this.lengths[position]) / this.averageLength;
        const hit = found.get(position) ?? { score: 0, weight: 0 };
        hit.score += (weight * count * (this.k1 + 1)) / (count + this.k1 * length);
        hit.weight += weight;
        found.set(position, hit);
      }
    }
    return [...found]
      .sort(([, a], [, b]) => b.score - a.score)
      .slice(0, limit)
      .map(([position, { score, weight }]) => ({ id: this.documents[position].id, score, coverage: weight / total }));
  }
}
