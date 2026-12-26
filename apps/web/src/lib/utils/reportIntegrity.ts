import { createHash } from 'crypto';
import type { Block, Chunk } from '../types';
import { publicAnswerText } from './answerMarkdown.ts';

// A matching digest can still describe text that the UI must hide. Check
// the entire manuscript with the very same privacy filter as chat and export.
// The streaming form omits diagnostics, so they cannot count as body text.
export function isPublicReportText(text: string) {
  return !!text.trim() && publicAnswerText(text, true) === text;
}

// Bind the same visible records in chat, reconnect, Markdown and PDF.
// The quantitative review has its own evidence-only replay digest.
export function reportDigest(text: string, sources: Chunk[], review: string) {
  const hash = createHash('sha256');
  const append = (value: unknown) =>
    hash
      .update(
        JSON.stringify(value, (_key, value) => {
          if (!value || typeof value !== 'object' || Array.isArray(value))
            return value;
          return Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          );
        }),
      )
      .update('\n');
  append(text);
  for (const source of sources) append([source.content, source.metadata]);
  append(review);
  return hash.digest('hex');
}

// Ordinary questions can also request a report. Remember that decision on
// the source block so losing the review cannot turn one into an ordinary chat.
export function invalidReport(blocks: Block[] | null, mode?: string | null) {
  if (!Array.isArray(blocks) || blocks.some((b) => !b)) return true;
  const required =
    mode === 'deepResearch' ||
    blocks.some(
      (b) =>
        b.type === 'reportReview' || (b.type === 'source' && b.requiresReview),
    );
  return required && !verifiedReport(blocks);
}

export function verifiedReport(blocks: Block[]) {
  if (!Array.isArray(blocks) || blocks.some((b) => !b)) return;

  const reviews = blocks.filter((b) => b.type === 'reportReview');
  const texts = blocks.filter((b) => b.type === 'text');
  const references = blocks.filter((b) => b.type === 'source');
  if (reviews.length !== 1 || texts.length !== 1 || references.length !== 1)
    return;
  const review = reviews[0],
    text = texts[0].data,
    sources = references[0].data;
  if (
    typeof text !== 'string' ||
    !isPublicReportText(text) ||
    !Array.isArray(sources) ||
    !sources.length ||
    typeof review.data !== 'string' ||
    !review.data.trim() ||
    sources.some((s) => typeof s?.content !== 'string' || !s.metadata) ||
    review.digest !== reportDigest(text, sources, review.data)
  )
    return;
  return { text, sources, review };
}
