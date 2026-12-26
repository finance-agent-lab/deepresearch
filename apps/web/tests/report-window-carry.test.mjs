import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedWindows } from './research-fixtures.mjs';
import { evidenceTokens } from '../src/lib/agents/search/evidence.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import {
  originalReader,
  partitionOriginal,
} from '../src/lib/agents/search/sourceWindows.ts';

const modelId = 'gpt-4o';
const budget = { ...reportBudget(modelId, 'archive'), evidenceTokens: 2048 };
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://archive.example/table',
    plainBody: true,
    ...metadata,
  },
});
const numbered = (n) => Array.from({ length: n }, (_, i) =>
  source('Record ' + i + '. ' + 'Longitudinal observation. '.repeat(12),
    { page: i + 1 }));
const archive = [
  'Opening.\r\n',
  'Station log entry with no exception.\r\n'.repeat(600),
  'Scope: winter departures only.\r\n',
  'Station log entry without delay.\r\n'.repeat(600),
  'Erratum: the last train did not run. 🚆',
].join('');
const mock = (read) => ({
  modelId,
  async generateObject({ messages }) {
    const [, need, ...lines] = messages[1].content.split('\n');
    const rows = lines.map(JSON.parse);
    return read(rows, need);
  },
});
const choose = (reader, rows, need) => reader.select([rows], [], [], need);

test('a new gap cannot displace decisive middle and end records before a chapter cites them', async () => {
  const data = source(archive);
  const reader = originalReader(
    mock((rows, need) =>
      reviewedWindows(rows, (row) =>
        need === 'scan' && (row.content.includes('Scope:') || row.content.includes('Erratum:'))
          ? 'decisive'
          : need === 'recover',
      )),
    budget,
    'audit',
  );
  const first = await choose(reader, [data], 'scan');
  assert.ok(first.some((s) => s.content.includes('Scope:')));
  assert.ok(first.some((s) => s.content.includes('Erratum:')));
  assert.ok(reader.omitted() > 0);
  const next = await choose(reader, [structuredClone(data)], 'weekday comparison');
  assert.deepEqual(next, first);
  const rest = await reader.supplement(next, [data], 'recover', 100000);
  const complete = [...next, ...rest].sort((a, b) => a.metadata.start - b.metadata.start);
  let at = 0;
  for (const part of complete) {
    assert.equal(part.metadata.start, at);
    at += part.content.length;
    assert.equal(part.metadata.end, at);
  }
  assert.equal(complete.map((s) => s.content).join(''), archive);
  assert.equal(reader.omitted(), 0);
});

test('an earlier intact reading can later shrink to the decisive span under pressure', async () => {
  const input = source('one two three four five six seven eight.\n'.repeat(560) +
    'Erratum: do not count the interrupted trial.');
  const roomy = { ...budget, evidenceTokens: 8192 };
  const cost = evidenceTokens([input], roomy);
  assert.ok(cost > 3000 && cost <= roomy.evidenceTokens);
  const reader = originalReader(
    mock((rows, need) => reviewedWindows(rows, (r) =>
      need === 'first' && r.content.includes('Erratum:') ? 'decisive' : false)),
    roomy,
    'audit',
  );
  assert.deepEqual(await choose(reader, [input], 'first'), [input]);
  const second = await choose(reader, [...numbered(140), input], 'other evidence');
  assert.ok(second.some((r) => r.content.includes('Erratum:')));
  assert.ok(second.every((r) => r.content !== input.content));
  assert.ok(evidenceTokens(second, roomy) <= roomy.evidenceTokens);
});

test('a new citation can move a cut without displacing either end of a previously decisive window', async () => {
  const body = Array.from({ length: 800 }, (_, i) =>
    'Log record ' + i + ': the observation ended after shift ' + i + '.').join('\r\n');
  const data = source(body);
  const pivot = Math.floor(body.length / 2);
  let marked;
  const reader = originalReader(
    mock((rows, need) => reviewedWindows(rows, (r) => {
      if (need !== 'scan' || r.start > pivot || r.end <= pivot) return false;
      marked = r;
      return 'decisive';
    })),
    budget,
    'audit',
  );
  await choose(reader, [data], 'scan');
  assert.ok(marked.start > 28 && marked.end < body.length);
  const quote = body.slice(marked.start - 28, marked.start + 28);
  const next = await reader.select(
    [[data]], [{ source: data, quote, required: true }], [], 'new comparison',
  );
  assert.ok(next.some((r) => r.content.includes(quote)));
  let through = marked.start;
  for (const item of next) {
    const { start, end } = item.metadata;
    assert.equal(item.content, body.slice(start, end));
    if (start <= through && through < end) through = end;
  }
  assert.ok(through >= marked.end);
});

test('cumulative decisive observations cannot disappear when the next batch fills the evidence budget', async () => {
  const data = numbered(80);
  let n = 0;
  while (n < data.length && evidenceTokens(data.slice(0, n + 1), budget) <= budget.evidenceTokens)
    n++;
  assert.ok(n > 1 && n < data.length);
  assert.ok(data.every((s) => evidenceTokens([s], budget) < budget.evidenceTokens / 8));
  const reader = originalReader(
    mock((rows, need) => reviewedWindows(rows, (r) =>
      (need === 'first' ? r.page <= n : r.page === n + 1) ? 'decisive' : false)),
    budget,
    'audit',
  );
  const kept = await choose(reader, data, 'first');
  assert.equal(kept.length, n);
  await assert.rejects(choose(reader, data, 'next'), /Report context exhausted/);
});

test('a prior disposition cannot import missing files, or transfer to a new version at the same page', async () => {
  const rows = numbered(100);
  const last = rows.at(-1);
  const reader = originalReader(
    mock((batch, need) => reviewedWindows(batch, (row) =>
      need === 'first' && row.page === rows.length ? 'decisive' : false)),
    budget,
    'audit',
  );
  assert.deepEqual(await choose(reader, rows, 'first'), [last]);
  const earlier = rows.slice(0, -1);
  assert.deepEqual(await choose(reader, earlier, 'rest'), []);
  const replacement = { ...last, content: last.content + 'New revision.' };
  assert.deepEqual(await choose(reader, [...earlier, replacement], 'rest'), []);
  assert.deepEqual(await choose(reader, rows, 'rest'), [last]);
});

test('cached split records keep their offsets but never publish stale titles or attachment aliases', async () => {
  const file = (title) => source(archive, {
    title,
    url: 'file_id://archive',
    fileId: 'archive',
    aliases: [{ fileId: 'copy', name: title + '.txt' }],
  });
  const seen = [];
  const reader = originalReader(
    mock((rows) => {
      seen.push(...rows);
      return reviewedWindows(rows, (row) => row.content.includes('Erratum:'));
    }),
    budget,
    'audit',
  );
  const first = await choose(reader, [file('first')], 'scan');
  assert.ok(first.length);
  const count = seen.length;
  await choose(reader, [file('first')], 'scan');
  assert.equal(seen.length, count);
  const second = await choose(reader, [file('final')], 'scan');
  assert.equal(seen.length, 2 * count);
  assert.ok(seen.slice(count).every((r) => r.title === 'final' &&
    r.alsoFiledAs[0] === 'final.txt'));
  assert.ok(first.every((p) => p.metadata.title === 'first'));
  assert.ok(second.every((p) => p.metadata.aliases[0].name === 'final.txt'));
  assert.deepEqual(second.map((p) => p.metadata.start), first.map((p) => p.metadata.start));
});

test('a provider context error subdivides only complete records and reuses successful child batches', async () => {
  const data = numbered(63);
  const read = [];
  let calls = 0;
  const reader = originalReader(
    mock((rows) => {
      calls++;
      if (rows.length > 3)
        throw Object.assign(new Error('provider context limit'), { code: 'context_length_exceeded' });
      read.push(...rows.map((r) => r.page));
      return reviewedWindows(rows, () => false);
    }),
    budget,
    'audit',
  );
  assert.deepEqual(await choose(reader, data, 'scan'), []);
  assert.deepEqual(read, data.map((s) => s.metadata.page));
  const completed = calls;
  await choose(reader, data, 'scan');
  assert.equal(calls, completed);
});

test('overlapping windows cannot substitute for an omitted interval even with a matching count', async () => {
  const [first, second] = partitionOriginal(source(archive), budget, 256);
  const repeated = {
    content: second.content,
    metadata: {
      ...second.metadata,
      start: second.metadata.start - 1,
      end: second.metadata.end - 1,
    },
  };
  const reader = originalReader(mock(assert.fail), budget, 'audit');
  await assert.rejects(choose(reader, [first, repeated], 'scan'), /Incomplete original coverage/);
});
