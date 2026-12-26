import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceTokens } from '../src/lib/agents/search/evidence.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import {
  originalReader,
  partitionOriginal,
  retainedContext,
} from '../src/lib/agents/search/sourceWindows.ts';

const modelId = 'gpt-4o';
const budget = { ...reportBudget(modelId, 'ledger'), evidenceTokens: 4096 };
const row = (content, metadata = {}) => ({
  content,
  metadata: {
    url: 'https://archive.example/log',
    evidenceType: 'excerpt',
    plainBody: true,
    ...metadata,
  },
});
const piece = (content, start, metadata = {}) => row(content, {
  revision: 'physical-read',
  page: 3,
  start,
  end: start + content.length,
  continuesBefore: true,
  continuesAfter: true,
  ...metadata,
});

test('same-page repeat needs the qualifier after the last occurrence and the scope before the first', () => {
  const quote = '本期完成300件';
  const source = piece('本期完成３００件。甲部本期完成300件。乙部本期完成 300 件', 120);
  const anchor = { source, quote, page: 3, required: true };
  const missing = retainedContext([source])([anchor]);
  assert.deepEqual(missing.map((g) => g.kind).sort(), ['after', 'before']);
  const before = piece('仅限初审，', source.metadata.start - '仅限初审，'.length, {
    continuesBefore: false,
  });
  const after = piece('，其中80件还待复核。', source.metadata.end, {
    continuesAfter: false,
  });
  const related = new Set();
  assert.deepEqual(retainedContext([after, source, before])([anchor], undefined, related), []);
  assert.deepEqual(related, new Set([before, after]));
});

test('identical words on a later PDF page cannot pull its unfinished sentence into the earlier page', () => {
  const quote = '本期完成300件';
  const left = '北站' + quote;
  const right = '南站' + quote;
  const source = piece(left + right, 123, {
    plainBody: false,
    continuesBefore: false,
    pdfSegments: [
      { start: 0, body: 0, end: left.length, page: 3, method: 'native' },
      { start: left.length, body: left.length, end: left.length + right.length, page: 4, method: 'native' },
    ],
  });
  const check = retainedContext([source]);
  assert.deepEqual(check([{ source, quote, page: 3 }]), []);
  assert.deepEqual(check([{ source, quote, page: 4 }]).map((g) => g.kind), ['after']);
});

test('a new whole-file anchor protects every repeated occurrence, including one across a cached cut', async () => {
  const line = 'The office closed in June.\r\n';
  const quote = 'The office closed in June.\r\nThe reopening was provisional.';
  const alternate = 'The oﬃce closed in June.\r\nThe reopening was provisional.';
  const left = quote + '\r\n' + line.repeat(1200) + line;
  const right = quote.slice(line.length) + '\r\n' + line.repeat(1200) + alternate;
  const content = left.padStart(right.length) + right.padEnd(left.length);
  const original = row(content);
  const cached = partitionOriginal(original, budget, budget.evidenceTokens / 8);
  assert.ok(cached.some((part) => part.metadata.end === content.length / 2));
  assert.ok(cached.some((part) => part.content.includes(quote)));
  const reader = originalReader(mockReading(), budget, 'ledger');
  await reader.select([[original]]);
  const selected = await reader.select([[original]], [{ source: original, quote, required: true }]);
  for (const index of [content.indexOf(quote), content.lastIndexOf(quote), content.indexOf(alternate)]) {
    assert.ok(index >= 0);
    const expected = index === content.indexOf(alternate) ? alternate : quote;
    assert.ok(selected.some(({ metadata: m }) => m.start <= index && m.end >= index + expected.length));
  }
});

function mockReading(onRead = () => '') {
  return {
    modelId,
    async generateObject({ messages }) {
      const [, need, ...lines] = messages[1].content.split('\n');
      const reviewed = lines.map((line) => {
        const record = JSON.parse(line);
        const quote = onRead(record, need);
        return { index: record.index, relevance: quote ? 'decisive' : 'unrelated', quote };
      });
      return { reviewed, priority: reviewed.filter((r) => r.quote).map((r) => r.index) };
    },
  };
}

const filler = 'Other completed observation.\n'.repeat(1200);
const record = 'Winter departures only, ' + 'pending '.repeat(930) +
  'CORRECTION ' + 'provisional '.repeat(930) + 'except the night shift.';

test('a decisive middle reading protects both ends across many hard cuts, even after a change of focus', async () => {
  const ledger = row(filler + record + '\n' + filler);
  const seen = [];
  const model = mockReading((part, need) => {
    if (need !== 'first') return '';
    if (part.end > filler.length && part.start < filler.length + record.length) seen.push(part);
    return part.content.includes('CORRECTION') ? 'CORRECTION' : '';
  });
  const reader = originalReader(model, budget, 'ledger');
  for (const need of ['first', 'another comparison']) {
    const kept = await reader.select([[ledger]], [], [], need);
    assert.ok(seen.length >= 5);
    assert.ok(kept.some((part) => part.content.includes(record)));
    assert.ok(evidenceTokens(kept, budget) <= budget.evidenceTokens);
    assert.ok(reader.omitted() > 0);
  }
});

test('when the connected record exceeds capacity the middle figure cannot be published alone', async () => {
  const ledger = row(filler + record.repeat(4).replaceAll('.', ',') + '\n' + filler);
  const model = mockReading((part) => part.content.includes('CORRECTION') ? 'CORRECTION' : '');
  const reader = originalReader(model, budget, 'ledger');
  await assert.rejects(reader.select([[ledger]]), /Report context exhausted/);
});

test('a decisive table row protects the remote header including units across later selections', async () => {
  const header = 'District | Month | Volume (litres)\nStation | April | Adjusted\n';
  const detail = 'East | April | 0\n'.repeat(1600);
  const ledger = row(header + detail + 'West | April | CORRECTION\n' + detail);
  const model = mockReading((part, need) =>
    need === 'first' && part.content.includes('CORRECTION') ? 'CORRECTION' : '');
  const reader = originalReader(model, budget, 'ledger');
  for (const need of ['first', 'next']) {
    const kept = await reader.select([[ledger]], [], [], need);
    assert.ok(kept.some((part) => part.content.includes('CORRECTION')));
    assert.ok(kept.some((part) => part.content.includes(header)));
    assert.ok(reader.omitted() > 0);
  }
});
