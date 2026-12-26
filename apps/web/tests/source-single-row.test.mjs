import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceBoundaries, tableRuns } from '../src/lib/agents/search/sourceBoundaries.ts';
import { partitionOriginal, retainedContext } from '../src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';

const subject = '甲部门仅含境内合同';
const amount = '退款后实际金额为一百万元';
const details = '本期调整范围包括历史退款。'.repeat(320);

for (const [name, row] of [
  ['HTML', [subject, details, amount].join(' | ')],
  ['tab-separated', [subject, details, amount].join('\t')],
  ['pipe-framed', '|' + subject + '|' + details + amount + '|'],
]) {
  test('a standalone ' + name + ' row retains its subject across cuts inside a long cell', () => {
    const lead = '报告说明。\r\n';
    const text = lead + row + '\r\n下一段另有适用范围。';
    const boundaries = sourceBoundaries(text, true);
    const start = text.indexOf('。', lead.length) + 1;
    const end = text.lastIndexOf('。', text.indexOf(amount)) + 1;
    assert.deepEqual(boundaries.tables, []);
    assert.deepEqual(tableRuns(text), []);
    assert.equal(boundaries.continued(start), true);
    assert.equal(boundaries.continued(end), true);
    assert.deepEqual(boundaries.recordEdges(start, end), {
      firstRecordEnd: lead.length + row.length,
      lastRecordStart: lead.length,
    });
    assert.equal(boundaries.continued(lead.length), false);
    assert.equal(boundaries.continued(lead.length + row.length), false);

    const record = {
      content: text,
      metadata: { plainBody: true, evidenceType: 'excerpt', url: 'https://example.org/ledger' },
    };
    const parts = partitionOriginal(record, reportBudget('gpt-4o', ''), 320, [
      { source: record, quote: amount, required: true },
    ]);
    assert.equal(parts.map((p) => p.content).join(''), text);
    const last = parts.find((p) => p.content.includes(amount));
    assert.ok(last?.metadata.continuesBefore);
    assert.equal(last.metadata.tableStart, undefined);
    const pin = { source: last, quote: amount, required: true };
    const neighbors = new Set();
    assert.deepEqual(retainedContext(parts)([pin], undefined, neighbors), []);
    assert.ok([...neighbors].some((part) => part.content.includes(subject)));
    const withoutSubject = parts.filter((part) => !part.content.includes(subject));
    assert.ok(retainedContext(withoutSubject)([pin]).some((gap) => gap.kind === 'before'));
  });
}

test('a single prose separator, absolute value or indentation does not make a continued row', () => {
  for (const text of [
    '正文 | 说明。下一句另有条件。',
    '取绝对值 |x|。下一句与公式无关。',
    '示例中写作 a || b。以下另述。',
    '\t段首带缩进。另一句另起说明。',
  ]) {
    const boundaries = sourceBoundaries(text, true);
    const at = text.indexOf('。') + 1;
    assert.equal(boundaries.continued(at), false);
    assert.deepEqual(boundaries.recordEdges(at, text.length), {});
    assert.deepEqual(boundaries.tables, []);
  }
});

test('isolated rows do not extend a neighboring table or duplicate its first row boundaries', () => {
  const rows = ['部门 | 范围 | 金额', '项目 | 境内 | 万元', '甲部 | 仅限本年。另计退款 | 10'];
  const alone = '乙部 | 另计进口。另有折扣 | 20';
  const text = alone + '\n\n' + rows.join('\n') + '\n\n' + alone;
  const boundaries = sourceBoundaries(text, true);
  assert.deepEqual(boundaries.tables, tableRuns(text));
  assert.equal(boundaries.tables.length, 1);
  const [table] = boundaries.tables;
  assert.equal(text.slice(table.start, table.end), rows.join('\n'));
  assert.equal(text.slice(table.start, table.headerEnd), rows.slice(0, 2).join('\n'));
  for (const start of [0, table.start, text.indexOf(rows[2]), text.lastIndexOf(alone)]) {
    const end = text.indexOf('\n', start);
    assert.deepEqual(boundaries.recordEdges(start + 1, start + 2), {
      firstRecordEnd: end < 0 ? text.length : end,
      lastRecordStart: start,
    });
  }
});
