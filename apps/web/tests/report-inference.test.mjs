import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import {
  inferenceScope,
  verifyInferences,
} from '../src/lib/agents/search/reportInferenceScope.ts';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/lib/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { inferenceReviewer } =
  await import('../src/lib/agents/search/reportInference.ts');
const { repairInferences } =
  await import('../src/lib/agents/search/reportEditor.ts');
hooks.deregister();
const src = (content, meta = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...meta },
});
const text = '本期合并经营活动现金净额低于当期购建固定资产的现金支出。';
const sources = [
  src(
    '[PDF 第 1 页]\n报告还列出其他业务。\n[PDF 第 4 页]\n' +
      text +
      '\n[PDF 第 5 页]\n[OCR 待核]\n某项目增量现金流为负。',
  ),
  src('[网页 第 6 段]\n业务板块 | 本年金额\n同表 [网页 第 8 段]\n工程 | 100'),
  src('来源不完整', { evidenceType: 'snippet' }),
  src('提到敏感性', { unverified: true }),
];
const statement =
  '集团经营现金少于购建支出，所以新增产线一定亏损[1]（PDF 第 4 页）。';
const check = (id, extra = {}) => ({
  id,
  verdict: 'unsupported',
  evidence: ['1.2'],
  basis: '集团经营现金未覆盖购建支出。',
  alternative: '存量业务周转变化也会影响集团净流入。',
  test: '须比较新增项目相对基准的增量收支。',
  ...extra,
});
const model = (callback) => ({
  async generateObject({ schema, messages }) {
    const { targets, passages } = JSON.parse(messages[1].content);
    return schema.parse({ reviews: callback(targets, passages, messages) });
  },
});
test('risk selection covers causal assertions and conditional decisions without treating every mention as a verdict', () => {
  const text = [
    '若集团现金不能覆盖支出，就可以认定新增产线亏损[1]（PDF 第 4 页）。',
    '集团现金不足以覆盖投资[1]（PDF 第 4 页）。因此下调对新增产线回报的判断。',
    statement,
    'The acquisition caused margins to rise [1] (PDF p. 4).',
    '模型输出导致的错判是否有所改善？',
    '不能证明成本下降。',
    '不能认定新增产线盈利。',
    '不应据此下调对新项目回报的判断。',
    '无法确认企业整体生产率有所提升。',
    '已保护的内容导致误判。',
    '```',
    'the acquisition led to record profits',
    '```',
  ].join('\n');
  const tasks = inferenceScope(sources, ['已保护的内容导致误判。']).select(
    text,
  );
  assert.deepEqual(
    tasks.map((t) => t.line),
    [1, 2, 3, 4],
  );
  assert.ok(tasks.every((t) => t.evidence.join() === '1.2'));
});

test('an inference can never borrow another page, table row, paragraph, unverified source or link', () => {
  const { select, index } = inferenceScope(sources, []);
  for (const [ref, ids] of [
    ['[1]（PDF 第 1 页）', ['1.1']],
    ['[1]（PDF 第 5 页）', []],
    ['[1]', []],
    ['[3][4]', []],
    ['[2](https://example.com)', []],
    ['[2]（网页第9段）', []],
    ['[2]（网页第8段）[2]', ['2.1.2']],
    ['[2]（网页第6段）', ['2.1']],
    ['[1]（PDF 第 4 页）[2]（网页第8段）', ['1.2', '2.1.2']],
  ])
    assert.deepEqual(
      select('另一事件[2]。该因素导致价格下跌' + ref + '。')[0].evidence,
      ids,
      ref,
    );
  assert.equal(index.get('2.1.2').text, '工程 | 100');
  assert.ok(!index.get('2.1').text.includes('100'));
});

test('edits invalidate the reviewed context, including when only its factual premise changes', async () => {
  let calls = 0;
  const inspect = inferenceReviewer(
    model((targets, passages) => {
      calls++;
      assert.deepEqual(
        passages.map((p) => p.id),
        ['1.2'],
      );
      return targets.map((t) => check(t.id));
    }),
    sources,
    [],
  );
  const draft = '观察到库存增加。' + statement;
  const original = await inspect(draft);
  assert.equal(original.findings.length, 1);
  assert.equal((await inspect(draft)).batches, 0);
  assert.equal((await inspect(draft.replace('增加', '下降'))).batches, 1);
  assert.equal(
    (await inspect('集团经营现金覆盖不足，无法推断单个项目盈亏。')).reviews
      .length,
    0,
  );
  assert.equal(calls, 2);
});

test('batch limits preserve every candidate and do not truncate the last cited passage', async () => {
  const batches = [];
  const inspect = inferenceReviewer(
    model((targets, passages) => {
      batches.push(targets.length);
      assert.equal(passages.at(-1).text, text);
      return targets.map((t) => check(t.id));
    }),
    sources,
    [],
  );
  const report = Array.from(
    { length: 25 },
    (_, i) => '观察' + i + '。' + statement,
  ).join('\n');
  const result = await inspect(report);
  assert.deepEqual(batches, [12, 12, 1]);
  assert.equal(result.reviews.length, 25);
  assert.equal(result.reviews.at(-1).line, 25);
  assert.equal((await inspect(report)).batches, 0);
});

test('missing decisions, foreign passage IDs, empty analysis and unsupported positive claims fail closed', async () => {
  for (const invalid of [
    [],
    [check(2)],
    [check(1, { test: '' })],
    [check(1, { alternative: '无' })],
    [check(1, { evidence: ['1.1'] })],
    [check(1, { evidence: [], verdict: 'identified_effect' })],
    [check(1), check(1)],
  ]) {
    let calls = 0;
    const inspect = inferenceReviewer(
      model(() => {
        calls++;
        return invalid;
      }),
      sources,
      [],
    );
    await assert.rejects(
      inspect(statement),
      (e) => e.stage === 'report.inference',
    );
    assert.equal(calls, 2);
  }
});

test('dissent requires the actual target and its own original passage and survives independent replay', async () => {
  const inspect = inferenceReviewer(
    model(() => [check(1)]),
    sources,
    [],
  );
  const manuscript =
    '现有证据只证明集团经营现金覆盖不足，无法判断项目盈亏[1]（PDF 第 4 页）。';
  const result = await inspect(manuscript);
  const r = {
    id: 1,
    error: 'invented_stronger_claim',
    reason: '原文只比较了集团现金，正文明确说明这种比较无法判断项目的盈亏。',
    token: '@q1',
  };
  const loc = reviewQuoteLocations(evidenceContext(sources), sources, [
    { id: 1, sourceIndex: 1, page: 4 },
  ]);
  const quote = loc.lookup(r.token);
  const proof = result.prove(r, quote);
  assert.equal(proof.quote, text);
  for (const bad of [
    undefined,
    { ...quote, page: 1 },
    { ...quote, text: '没有这项数据' },
    { ...quote, sourceIndex: 2 },
  ])
    assert.equal(result.prove(r, bad), undefined);
  assert.equal(result.prove({ ...r, id: 2 }, quote), undefined);
  assert.equal(result.prove({ ...r, reason: '没错' }, quote), undefined);
  const verify = (p, doc = manuscript, checks = result.reviews) =>
    verifyInferences(doc, sources, [], checks, p);
  assert.equal(verify([proof]), undefined);
  for (const invalid of [
    [],
    [{ ...proof, part: '1.1' }],
    [{ ...proof, quote: '不存在的有效文字证据' }],
    [proof, proof],
  ])
    assert.ok(verify(invalid));
  assert.ok(verify([proof], statement));
  assert.ok(verify([proof], manuscript, []));
});

test('a local causal correction cannot replace a neighboring paragraph, heading or evidence', async () => {
  const line = '销量增长摊薄了固定成本[1]（PDF 第 4 页）。';
  const draft = '## 供给\n\n' + line + '\n\n后续比较。';
  const fixed =
    '销量增长也可能来自库存减少，需核对产量和单位成本[1]（PDF 第 4 页）。';
  const run = (replacement, review = () => []) =>
    repairInferences(
      {
        config: {
          llm: {
            async generateObject() {
              return {
                edits: [
                  { line: 3, replacement, reason: '销量无法识别成本变化' },
                ],
              };
            },
          },
        },
        followUp: '分析销量',
        chatHistory: [],
      },
      draft,
      ['第3行，销量无法识别固定成本。'],
      '原始材料',
      () => [],
      [],
      review,
    );
  assert.equal(await run(fixed), draft.replace(line, fixed));
  assert.equal(await run(fixed, () => ['仍有风险']), undefined);
  await assert.rejects(
    run('## 标题'),
    (e) => e.stage === 'report.editor.corrections',
  );
});

test('an asserted measured outcome is selected even without a connective while a denied outcome is not', () => {
  const report = [
    '不同地区的结果不同，该研究分析了企业整体生产率[1]。',
    '该研究未分析企业整体生产率[1]。',
    '该研究拟于下阶段分析企业整体生产率[1]。',
    '不能确认该研究分析了企业整体生产率[1]。',
    '是否分析了公司整体生产率[1]？',
    '如果该研究分析了企业整体生产率，需核查方法[1]。',
  ].join('\n');
  const selected = inferenceScope(
    [src('The study did not analyse company-wide productivity.')],
    [],
  ).select(report);
  assert.deepEqual(
    selected.map((t) => t.line),
    [1],
  );
  assert.deepEqual(selected[0].evidence, ['1.1']);
});
