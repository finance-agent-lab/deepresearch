// The same lexical vocabulary powers SQLite passage search and in-memory
// ranking of small web result sets. Query text never becomes an FTS operator.
const token =
  /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[-.](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;
const ignore = new Set(
  '的 了 是 和 与 在 请 吗 有 为 于 或 这 个 及 中 也 并 the in of to an and or on a is'.split(
    ' ',
  ),
);
export function terms(value: string) {
  const words: string[] = [];
  for (const [word] of value.normalize('NFKC').toLowerCase().matchAll(token)) {
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      for (const [i, c] of chars.entries()) {
        if (!ignore.has(c)) words.push(c);
        if (i) words.push(chars[i - 1] + c);
      }
    } else {
      const components = word.split(/[-.]/);
      if (components.length > 1 && word.length < 80)
        words.push(components.join(''));
      for (const part of components)
        if (!ignore.has(part) && part.length <= 80) words.push(part);
    }
  }
  return words;
}

export function queryTerms(query: string) {
  const tokens = [...new Set(terms(query.slice(0, 1000)))];
  // Single Han characters are too broad alongside phrases. Include them
  // only when a query contains no compound term.
  const precise = tokens.filter((t) => !/^\p{Script=Han}$/u.test(t));
  return (precise.length ? precise : tokens).slice(0, 64);
}

export function bm25Scores(query: string, texts: string[]): number[] {
  if (!texts.length) return [];
  const keys = new Set(queryTerms(query));
  const df = new Map<string, number>();
  const docs = texts.map((text) => {
    const words = terms(text);
    const freq = new Map<string, number>();
    for (const t of words) if (keys.has(t)) freq.set(t, (freq.get(t) ?? 0) + 1);
    for (const t of freq.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    return { freq, length: words.length };
  });
  const avg = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
  const scores = docs.map(({ freq, length }) => {
    let score = 0;
    const norm = 1.2 * (0.25 + (0.75 * length) / avg);
    for (const [t, n] of freq) {
      const idf = Math.log(
        1 + (docs.length - df.get(t)! + 0.5) / (df.get(t)! + 0.5),
      );
      score += (idf * (n * 2.2)) / (n + norm);
    }
    return score;
  });
  const max = scores.reduce((n, s) => Math.max(n, s), 0);
  return scores.map((score) => (max > 0 ? score / max : 0));
}
