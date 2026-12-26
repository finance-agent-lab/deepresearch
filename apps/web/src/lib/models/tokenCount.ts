import cl100k from 'js-tiktoken/ranks/cl100k_base';
import o200k from 'js-tiktoken/ranks/o200k_base';

const vocabularies = { cl100k_base: cl100k, o200k_base: o200k };
type Encoding = keyof typeof vocabularies;
type Encoder = { pattern: RegExp; ranks: Map<string, number> };
const encoders = new Map<Encoding, Encoder>();

function encoder(encoding: Encoding) {
  const found = encoders.get(encoding);
  if (found) return found;
  // Use the installed tokenizer's public BPE data. A latin1 string here
  // represents bytes one-to-one, including tokens ending mid-codepoint.
  if (!Object.hasOwn(vocabularies, encoding))
    throw new Error('Unsupported token encoding');
  const { pat_str, bpe_ranks } = vocabularies[encoding];
  if (!pat_str || !bpe_ranks) throw new Error('Invalid token vocabulary');
  const ranks = new Map<string, number>();
  for (const line of bpe_ranks.split('\n')) {
    if (!line) continue;
    const fields = line.split(' ');
    const offset = Number(fields[1]);
    if (
      fields[0] !== '!' ||
      !Number.isSafeInteger(offset) ||
      offset !== ranks.size ||
      fields.length < 3
    )
      throw new Error('Invalid token vocabulary');
    for (let i = 2; i < fields.length; i++) {
      const bytes = Buffer.from(fields[i], 'base64').toString('latin1');
      if (!bytes || ranks.has(bytes))
        throw new Error('Invalid token vocabulary');
      ranks.set(bytes, offset + i - 2);
    }
  }
  for (let i = 0; i < 256; i++)
    if (!ranks.has(String.fromCharCode(i)))
      throw new Error('Invalid token vocabulary');
  const result = { pattern: new RegExp(pat_str, 'gu'), ranks };
  encoders.set(encoding, result);
  return result;
}

// Only the count is needed. On an unbroken passage, rescanning every
// remaining pair after every merge takes quadratic work. Keep a linked
// list of byte intervals and revisit only the two affected neighbours.
function pieceLength(bytes: string, ranks: Map<string, number>) {
  const n = bytes.length;
  if (n <= 1 || ranks.has(bytes)) return 1;
  const next = new Int32Array(n);
  const prev = new Int32Array(n);
  const heap: number[] = [];
  let count = n;
  for (let i = 0; i < n; i++) {
    next[i] = i + 1;
    prev[i] = i - 1;
  }
  function pair(at: number) {
    const end = next[at];
    if (end < 0 || end >= n) return;
    const rank = ranks.get(bytes.slice(at, next[end]));
    // Lowest rank first, breaking ties at the leftmost occurrence.
    if (rank !== undefined) return rank * n + at;
  }
  function schedule(at: number) {
    const candidate = pair(at);
    if (candidate === undefined) return;
    let i = heap.length;
    while (i) {
      const parent = (i - 1) >>> 1;
      if (heap[parent] <= candidate) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = candidate;
  }
  for (let i = 0; i < n - 1; i++) schedule(i);
  while (heap.length) {
    const key = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= heap.length) break;
        if (child + 1 < heap.length && heap[child + 1] < heap[child]) child++;
        if (last <= heap[child]) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = last;
    }
    const at = key % n;
    if (pair(at) !== key) continue; // One of these intervals already changed.
    const right = next[at];
    next[at] = next[right];
    next[right] = -1;
    count--;
    if (next[at] < n) {
      prev[next[at]] = at;
      schedule(at);
    }
    if (prev[at] >= 0) schedule(prev[at]);
  }
  return count;
}

// Treat special-token spellings as literal user text. Count complete
// regex matches, so a fixed character cut cannot change tokenization.
export function tokenLength(text: string, encoding: Encoding) {
  const { pattern, ranks } = encoder(encoding);
  let count = 0;
  const seen = new Map<string, number>();
  for (const [piece] of text.matchAll(pattern)) {
    let size = seen.get(piece);
    if (size === undefined) {
      size = pieceLength(Buffer.from(piece).toString('latin1'), ranks);
      if (piece.length <= 128 && seen.size < 4096) seen.set(piece, size);
    }
    count += size;
  }
  return count;
}
