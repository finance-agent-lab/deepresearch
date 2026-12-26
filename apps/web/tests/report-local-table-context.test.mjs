import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonReviewer } from '../src/lib/agents/search/reportComparisonReview.ts';
import { manuscriptContext } from '../src/lib/agents/search/reportInference.ts';
import { quantityLayout } from '../src/lib/agents/search/reportQuantityLayout.ts';

const modelId = 'gpt-4o';
const ids = (rows) => rows.map((row) => row.line);
const rows = [
  '## 营运',
  '### 北站',
  '北站按全年可比线路统计。',
  '| 线路 | 客流同比 |',
  '|---|---|',
  '| 甲 | 2% |',
  '| 乙 | 3% |',
  '| 丙 | 10% |',
  '| 丁 | 4% |',
  '| 戊 | 5% |',
  '北站不含临时线路。',
  '与两个表格无关的段落。',
  '另一段独立分析。',
  '### 南站',
  '南站仅计第四季度。',
  '| 线路 | 收入同比 |',
  '|---|---|',
  '| 甲 | 6% |',
  '| 乙 | 7% |',
  '| 丙 | 10% |',
  '| 丁 | 8% |',
  '| 戊 | 9% |',
  '南站已扣除退款。',
  '## 下一章',
  '另一章的依据。',
];

test('sparse local readings carry the headings and qualifications of both tables once', () => {
  for (const separator of ['\n', '\r\n']) {
    const text = rows.join(separator);
    const scope = manuscriptContext(text, undefined, [], modelId);
    const targets = [20, 8, 20];
    assert.deepEqual(scope(targets).manuscriptContext, { text });
    const local = scope(targets, true).manuscriptContext;
    assert.equal(local.scope, 'local');
    assert.equal(local.totalLines, rows.length);
    assert.deepEqual(local.omittedNeighbors, []);
    const expected = [1, 2, 3, 4, 5, 7, 9, 11, 14, 15, 16, 17, 19, 21, 23];
    assert.deepEqual(ids(local.neighbors), expected);
    const raw = text.split('\n');
    for (const row of local.neighbors) assert.equal(row.text, raw[row.line - 1]);
    const layout = quantityLayout(text);
    const batch = targets.map((n) => layout.units.find((u) => ids(u.lines).includes(n)));
    assert.deepEqual(ids(layout.context(batch, true).contextOnly), expected);
  }
});

test('existing structure fields and targeted lines are not repeated as surrounding rows', () => {
  const text = rows.join('\n');
  const layout = quantityLayout(text);
  const scope = manuscriptContext(text, undefined, [], modelId, {
    includedStructure: layout,
  });
  assert.deepEqual(ids(scope([8], true).manuscriptContext.neighbors), [3, 5, 7, 9, 11]);
  const selected = [3, 4, 8, 11];
  const local = scope(selected, true).manuscriptContext;
  assert.ok(local.neighbors.every((r) => !selected.includes(r.line)));
  assert.ok(!ids(local.neighbors).includes(2));
  assert.ok(ids(local.neighbors).includes(5));
  // A different section immediately after a table is not a table note.
  const end = [...rows.slice(0, 10), '## 其他章节', '其他章节说明。'].join('\n');
  const atEnd = manuscriptContext(end, undefined, [], modelId)([8], true);
  assert.ok(!ids(atEnd.manuscriptContext.neighbors).includes(11));
});

test('a long adjacent row cannot displace the table scope or the final qualification', () => {
  const text = rows.with(6, '| 乙 |' + ' detail'.repeat(4200) + ' |').join('\n');
  const scope = manuscriptContext(text, undefined, [], 'gpt-4');
  const local = scope([8]).manuscriptContext;
  assert.equal(local.scope, 'local');
  assert.deepEqual(local.omittedNeighbors, [7]);
  assert.deepEqual(ids(local.neighbors), [1, 2, 3, 4, 5, 9, 11]);
});

test('a local comparison keeps its existing column fields and both notes without revealing inputs', async () => {
  const text = rows.with(11, '无关段落。'.repeat(400)).join('\n');
  const book = {
    plan: {
      inputs: ['上年', '本年'].map((period, i) => ({
        id: 'privateInput' + i, subject: '北站丙线', period, scope: '全年可比线路',
        metric: '客流', unit: '人', decimal: i ? '13860' : '12600',
      })),
      steps: [{
        id: 'privateStep', left: 'privateInput1', right: 'privateInput0',
        operation: 'growthPct', metric: '客流同比', unit: '%',
      }],
    },
    results: [{ id: 'privateStep', unit: '%', display: '10.00' }],
  };
  let calls = 0;
  const inspect = comparisonReviewer({
    modelId,
    generateObject({ messages }) {
      calls++;
      const wire = messages[1].content;
      const { amounts, paragraphs, manuscriptContext: scope } = JSON.parse(wire);
      if (scope.text) {
        assert.equal(scope.text, text);
        throw Object.assign(new Error('large'), { code: 'context_length_exceeded' });
      }
      assert.doesNotMatch(wire, /private|13860|12600|无关段落/);
      assert.deepEqual(paragraphs, [{ line: 8, text: rows[7] }]);
      assert.equal(amounts[0].headings, '## 营运\n### 北站');
      assert.equal(amounts[0].header, rows[3]);
      assert.deepEqual(ids(scope.neighbors), [3, 5, 7, 9, 11]);
      return { reviews: [{
        id: 1, verdict: 'supported', step: 1, literal: '10%', decimal: '10',
        unit: '%', basis: '北站丙线可比客流的全年同比。',
      }] };
    },
  }, [], book);
  const result = await inspect(text, {
    quantities: [{ origin: 'calculation', line: 8, claim: '10%', stepId: 'privateStep' }],
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.findings, []);
});
