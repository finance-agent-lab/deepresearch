import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedWindows } from './research-fixtures.mjs';
import { evidenceContext, evidenceTokens } from '../src/lib/agents/search/evidence.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import {
  originalReader, partitionOriginal,
} from '../src/lib/agents/search/sourceWindows.ts';

const modelId = 'gpt-4o';
const base = reportBudget(modelId, 'ledger');
const original = (content) => ({
  content,
  metadata: { url: 'https://example.org/log', evidenceType: 'excerpt', plainBody: true },
});
const client = (pick = () => false) => ({
  modelId,
  generateObject({ messages }) {
    const [, focus, ...lines] = messages[1].content.split('\n');
    return reviewedWindows(lines.map(JSON.parse), (row) => pick(row, focus));
  },
});

test('whole-source repeats can be compacted under pressure without moving a fixed slice', async () => {
  const entry = original('pending delivery '.repeat(1800));
  const other = original('Unrelated archival item.\n'.repeat(1000));
  const budget = { ...base, evidenceTokens: evidenceTokens([entry], base) + 650 };
  const pieces = partitionOriginal(entry, budget, Math.floor(budget.evidenceTokens / 8));
  assert.ok(evidenceTokens(pieces, budget) > budget.evidenceTokens);
  const quote = 'delivery';
  assert.ok(pieces.every((s) => s.content.includes(quote)));
  const center = entry.content.length / 2;
  const reader = originalReader(client((r, focus) =>
    focus === 'center' && r.start <= center && center < r.end && r.content.includes(quote)
  ), budget, 'ledger');
  const [whole] = await reader.select([[entry]]);
  assert.equal(whole, entry);
  const [fixed] = await reader.select([[entry, other]], [], [], 'center');
  assert.ok(fixed.metadata.start > 0 && fixed.metadata.end < entry.content.length);
  const anchor = { source: whole, quote, required: true };
  for (const pins of [
    [anchor],
    [anchor, { source: fixed, quote, required: true }],
  ]) {
    const chosen = await reader.select([[entry, other]], pins, [], 'reassess');
    assert.equal(chosen.map((part) => part.content).join(''), entry.content);
    assert.ok(evidenceTokens(chosen, budget) <= budget.evidenceTokens);
    if (pins.length === 1) assert.equal(chosen.length, 1);
    else assert.ok(chosen.some(({ content, metadata: m }) =>
      m.start === fixed.metadata.start && m.end === fixed.metadata.end && content === fixed.content));
    assert.deepEqual(reader.missingContext(), []);
  }
});

test('overlapping normalized matches form one protected interval even with many equivalent pins', () => {
  const prefix = 'ﬁeld\tcolumn\r\n'.repeat(480);
  const number = '０'.repeat(900);
  const entry = original(prefix + number + '\r\n' + prefix);
  const anchors = Array.from({ length: 100 }, (_, i) => ({
    source: entry, quote: (i % 2 ? '0' : '０').repeat(8), required: true,
  }));
  const parts = partitionOriginal(entry, base, 360, anchors, 4096);
  assert.equal(parts.map((part) => part.content).join(''), entry.content);
  const hit = parts.find((part) => part.content.includes(number));
  assert.ok(hit);
  assert.equal(hit.metadata.start + hit.content.indexOf(number), prefix.length);
});

test('a follow-up reads the preceding delivered window as context only', async () => {
  const entry = original('ledger entry '.repeat(4000));
  const budget = { ...base, evidenceTokens: 2048 };
  let prior, observed;
  const reader = originalReader(client((r, focus) => {
    if (focus === 'opening') return r.start === 0;
    if (r.start !== prior.metadata.end) return false;
    observed = r.precedingContext;
    return !!observed;
  }), budget, 'ledger');
  const initial = await reader.select([[entry]], [], [], 'opening');
  prior = initial.at(-1);
  assert.ok(prior.metadata.continuesAfter);
  const more = await reader.supplement(initial, [], 'new question', budget.evidenceTokens);
  assert.equal(observed, prior.content.slice(-180));
  assert.equal(more[0].metadata.start, prior.metadata.end);
  assert.ok(!evidenceContext(more).includes('precedingContext'));
  for (const part of more)
    assert.equal(part.content, entry.content.slice(part.metadata.start, part.metadata.end));
});
