import assert from 'node:assert/strict';
import test from 'node:test';
import { quantityLayout } from '../src/lib/agents/search/reportQuantityLayout.ts';
import {
  quantityIssue,
  verifyQuantities,
} from '../src/lib/agents/search/semanticCalculations.ts';

const question = '预算是十万元。请逐项核对。';
const ids = (lines) => lines.map(({ line }) => line);
const clean = (lines) => ({ checkedLines: ids(lines), problems: [], quantities: [] });
const amount = (line, claim = '十万元', origin = 'user', sources = []) => ({
  line, claim, origin, sources, stepId: '', decimal: '', unit: '',
});
const objection = (line) => ({ line, quote: '翻了一番', reason: '缺少基期依据。' });
const inputLimit = () => Object.assign(new Error('oversized'), { code: 'context_length_exceeded' });
const outputLimit = () => Object.assign(new Error('incomplete'), { finishReason: 'length' });
const protocolFailure = (error) => error.stage === 'report.quantities';

// Supply only responses for the actual target lines. Count the public
// callback independently of the number of requests, retries and splits.
function review(text, respond, { records = [], scenario, modelId = 'gpt-4o' } = {}) {
  const receipts = [];
  const llm = {
    modelId,
    async generateObject(request) {
      assert.equal(receipts.length, 0, 'a partial batch escaped as a receipt');
      const body = JSON.parse(request.messages[1].content.split('\n')[0]);
      assert.equal(body.question, question);
      const targets = new Set(ids(body.lines));
      for (const { line } of body.contextOnly ?? []) assert.ok(!targets.has(line));
      return respond(body, request);
    },
  };
  const result = verifyQuantities(
    llm, question, text, records, undefined, scenario, (r) => receipts.push(r),
  );
  return { result, receipts };
}

test('a long draft covers every nonblank line once and commits one ordered receipt including the tail', async () => {
  const raw = ['## 预算', '预算十万元。'];
  for (let i = 0; i < 320; i++) {
    if (i % 7 === 0) raw.push('   ');
    raw.push(i === 15 || i === 210 ? '收入翻了一番。' : '其余条件待确认。');
  }
  raw.push('预算十万元。', '', '最后一项也翻了一番。', '');
  const text = raw.join('\n');
  const expected = raw.flatMap((line, i) => line.trim() ? [i + 1] : []);
  const seen = [];
  const { receipts, result } = review(text, ({ lines, scope, totalLines }) => {
    assert.equal(totalLines, raw.length);
    for (const row of lines) assert.equal(row.text, raw[row.line - 1]);
    seen.push({ scope, lines: ids(lines) });
    const reversed = [...lines].reverse();
    return {
      checkedLines: ids(reversed),
      quantities: reversed.filter((r) => r.text.includes('十万元')).map((r) => amount(r.line)),
      problems: reversed.filter((r) => r.text.includes('翻了一番')).map((r) => objection(r.line)),
    };
  });
  assert.deepEqual(await result, Array(3).fill('翻了一番'));
  assert.ok(seen.length > 1 && seen.some((batch) => batch.scope === 'local'));
  assert.deepEqual(seen.flatMap((batch) => batch.lines).sort((a, b) => a - b), expected);
  assert.equal(receipts.length, 1);
  const [saved] = receipts;
  assert.deepEqual(saved.checkedLines, expected);
  assert.deepEqual(saved.quantities, [amount(2), amount(raw.length - 3)]);
  assert.deepEqual(saved.findings, expected.filter((n) => raw[n - 1].includes('翻了一番')).map(objection));
  assert.equal(saved.findings.at(-1).line, raw.length - 1);
  assert.equal(quantityIssue(saved, question, text, []), undefined);
});

test('a small input window subdivides whole lines before sending a request', async () => {
  // The draft alone exceeds the model's available input tokens. A few
  // complete rows plus the instructions and schema still fit comfortably.
  const raw = Array.from({ length: 10 }, (_, i) => 'Paragraph ' + i + ' example'.repeat(700));
  const targets = [];
  const { result, receipts } = review(raw.join('\n'), ({ scope, lines, contextOnly }) => {
    assert.equal(scope, 'local');
    assert.ok(lines.length + contextOnly.length < raw.length);
    for (const row of [...lines, ...contextOnly]) assert.equal(row.text, raw[row.line - 1]);
    targets.push(ids(lines));
    return clean(lines);
  }, { modelId: 'gpt-4' });
  assert.deepEqual(await result, []);
  assert.ok(targets.length > 1);
  assert.deepEqual(targets.flat(), raw.map((_, i) => i + 1));
  assert.equal(receipts.length, 1);
});

test('local context carries governing headings, table units, the divider, neighbors and notes', () => {
  const raw = [
    '## 分部', '### 经营口径', '单位为万元', '| 地区 | 本期 |', '| :--- | ---: |',
    '| 北 | 12 |', '| 东 | 13 |', '| 西 | 14 |', '| 南 | 15 |', '| 中 | 16 |',
    '注释仅含本期营业的门店。', '## 另一节', '其他内容。',
  ];
  for (const separator of ['\n', '\r\n']) {
    const text = raw.join(separator);
    const layout = quantityLayout(text);
    const unit = (n) => layout.units.find((item) => ids(item.lines).includes(n));
    assert.deepEqual(ids(unit(4).lines), [4, 5]);
    assert.equal(layout.header(8).trimEnd(), raw[3]);
    const local = layout.context([unit(8)], true);
    assert.deepEqual(ids(local.contextOnly), [1, 2, 3, 4, 5, 7, 9, 11]);
    assert.deepEqual(layout.units.flatMap((u) => u.lines.map((r) => r.text)), text.split('\n'));
    assert.equal(layout.header(13), undefined);
    assert.equal(layout.headings(13).trimEnd(), '## 另一节');
  }
});

test('an unmatched math opener before a code fence cannot absorb the next formula', () => {
  const text = [
    '原样保留 $$', '~~~text', '## 代码中的标题', '~~~', '$$', 'x = y', '+ z', '$$', '尾注。',
  ].join('\n');
  const layout = quantityLayout(text);
  assert.deepEqual(layout.units.map((u) => ids(u.lines)), [[1], [2, 3, 4], [5, 6, 7, 8], [9]]);
  assert.equal(layout.headings(9), '');
});

test('a provider split keeps complete formulas and chart JSON with its original source indices', async () => {
  const quotes = ['上年销售为12万元。', '本年销售为18万元。'];
  const code = [
    '{"sourceIndices":[1],',
    '"xAxis":{"data":["上年","本年"]},',
    '"series":[{"type":"bar","data":[12,18]}]}',
  ];
  const points = quotes.map((quote, i) => ({ index: i + 1, quote, page: 3 }));
  const records = [{
    content: quotes.join('\n'),
    metadata: {
      evidenceType: 'excerpt', page: 3, url: 'https://example.org/table',
      verifiedFigures: [{ code: code.join('\n'), points }],
    },
  }];
  const text = [
    '## 读数', '$$', 'y = x', '', '+ z', '$$', '~~~echart', ...code, '~~~',
    '\\[', 'a = b', '\\]', '结尾说明。',
  ].join('\n');
  const expectedUnits = [[1], [2, 3, 5, 6], [7, 8, 9, 10, 11], [12, 13, 14], [15]];
  assert.deepEqual(quantityLayout(text).units.map((u) => ids(u.lines)), expectedUnits);
  const leaves = [];
  const { receipts, result } = review(text, ({ lines }) => {
    const target = ids(lines);
    const units = expectedUnits.filter((part) => part.some((n) => target.includes(n)));
    assert.deepEqual(target, units.flat());
    if (units.length > 1) throw inputLimit();
    leaves.push(target);
    const response = clean(lines);
    if (target.includes(10)) {
      assert.deepEqual(lines.slice(1, -1).map((r) => r.text), code);
      response.quantities = points.map(({ page, quote }, i) =>
        amount(10, i ? '18' : '12', 'original', [{ sourceIndex: 1, page, quote }]));
    }
    return response;
  }, { records });
  assert.deepEqual(await result, []);
  assert.deepEqual(leaves, expectedUnits);
  assert.equal(receipts.length, 1);
  assert.deepEqual(ids(receipts[0].quantities), [10, 10]);
  assert.equal(quantityIssue(receipts[0], question, text, records), undefined);
});

const short = ['## 预算', '', '预算十万元。', '只计在营门店。', '收入翻了一番。'].join('\n');

test('a child cannot omit the final line, repeat a line or borrow any context-only or blank line', async () => {
  for (const invalid of [
    { checkedLines: [4] },
    { checkedLines: [4, 4] },
    { checkedLines: [2, 5] },
    { checkedLines: [3, 5] },
    { checkedLines: [4, 6] },
    { quantities: [amount(3)] },
    { problems: [{ line: 3, quote: '十万元', reason: '依据不足。' }] },
  ]) {
    let rejected = 0;
    const { result, receipts } = review(short, ({ lines, contextOnly }) => {
      if (lines.length === 4) throw inputLimit();
      if (lines[0].line === 1) return clean(lines);
      assert.ok(ids(contextOnly).includes(3));
      rejected++;
      return { ...clean(lines), ...invalid };
    });
    await assert.rejects(result, protocolFailure);
    assert.equal(rejected, 2, 'a protocol failure is not permission to redivide');
    assert.deepEqual(receipts, []);
  }
});

for (const [kind, fail] of [['output', outputLimit], ['input', inputLimit]]) {
  test('a rejected parent retains both a valid amount and an objection after an ' + kind + ' limit', async () => {
    let parent = 0, left = 0, right = 0;
    const { result, receipts } = review(short, ({ lines }, request) => {
      if (lines.length === 4) {
        if (++parent > 1) throw fail();
        const draft = {
          checkedLines: [1, 3, 4], problems: [objection(5)], quantities: [amount(3)],
        };
        // Exercise both a parsed response with a missing target and a
        // provider-side schema rejection with independently valid findings.
        if (kind === 'input') {
          draft.checkedLines.push('bad');
          request.onInvalidObject(draft);
          return request.schema.parse(draft);
        }
        return draft;
      }
      const response = clean(lines);
      if (lines[0].line === 1) {
        if (++left > 1) response.quantities.push(amount(3));
      } else if (++right > 1) response.problems.push(objection(5));
      return response;
    });
    assert.deepEqual(await result, ['翻了一番']);
    assert.deepEqual([parent, left, right], [2, 2, 2]);
    assert.deepEqual(receipts, [{
      checkedLines: [1, 3, 4, 5], problems: ['翻了一番'],
      findings: [objection(5)], quantities: [amount(3)],
    }]);
  });
}

test('an unlocatable objection cannot be discarded by subdividing a failed correction', async () => {
  let parent = 0;
  const { receipts, result } = review(short, ({ lines }) => {
    if (lines.length < 4) return clean(lines);
    if (++parent > 1) throw outputLimit();
    return { ...clean(lines), problems: [objection(3)] };
  });
  await assert.rejects(result, protocolFailure);
  assert.deepEqual(receipts, []);
});

test('a scenario must occur uniquely in the entire manuscript, even when each batch sees one copy', async () => {
  const scenario = '假设情景为二十万元。';
  for (const repeat of [false, true]) {
    const text = ['## 观察', repeat ? scenario : '尚无基数。', '## 推演', scenario].join('\n');
    const { result, receipts } = review(text, ({ lines, scenarioAuthorized }) => {
      assert.equal(scenarioAuthorized, true);
      if (lines.length === 4) throw inputLimit();
      const response = clean(lines);
      if (ids(lines).includes(4)) response.quantities.push(amount(4, '二十万元', 'scenario'));
      return response;
    }, { scenario });
    if (repeat) {
      await assert.rejects(result, protocolFailure);
      assert.deepEqual(receipts, []);
    } else {
      assert.deepEqual(await result, []);
      assert.deepEqual(receipts[0].quantities, [amount(4, '二十万元', 'scenario')]);
    }
  }
});

test('transport and cancellation errors propagate without another call or a partial receipt', async () => {
  for (const error of [new Error('connection reset'), new DOMException('cancelled', 'AbortError')]) {
    let calls = 0;
    const { result, receipts } = review(short, () => {
      calls++;
      throw error;
    });
    await assert.rejects(result, (cause) => cause === error);
    assert.equal(calls, 1);
    assert.deepEqual(receipts, []);
  }
});

test('a single oversized multiline formula cannot be published as a series of partial receipts', async () => {
  const text = '$$\nx = y\n+ z\n$$';
  const error = outputLimit();
  let attempts = 0;
  const { result, receipts } = review(text, ({ lines }) => {
    assert.deepEqual(ids(lines), [1, 2, 3, 4]);
    attempts++;
    throw error;
  });
  await assert.rejects(result, (cause) => cause === error);
  assert.equal(attempts, 2);
  assert.deepEqual(receipts, []);
});
