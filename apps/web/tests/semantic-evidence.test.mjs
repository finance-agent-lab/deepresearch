import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewedWindows, selectWindows } from './research-fixtures.mjs';
import { zodResponseFormat } from 'openai/helpers/zod';
import {
  analysisSchema,
  comparisonBasis,
  comparisonCoverage,
  comparisonIssues,
  requiredResults,
  terminalSteps,
  authorizeAnalysis,
  decline,
  replayAnalysis,
  verifyQuantities,
  joinedQuantityReview,
  quantityIssue,
  citationIssues,
  quantityDigest,
  proposalIssue,
  confirmBase,
  nativeQuote,
} from '../src/lib/agents/search/semanticCalculations.ts';
import {
  originalReader,
  originalRecords,
  partitionOriginal,
} from '../src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { evidenceTokens } from '../src/lib/agents/search/evidence.ts';
import {
  composeBlocks,
  writingTasks,
  reportLength,
} from '../src/lib/agents/search/reportBlocks.ts';
import {
  semanticFigures,
  originalPassages,
} from '../src/lib/agents/search/semanticFigures.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    url: 'https://example.org/report',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
const a = '上年同口径营收为壹佰万元整。',
  b = '本年同口径营收为一亿两千万元。';
const sources = [source('[PDF 第 3 页]\n' + a + '\n[PDF 第 8 页]\n' + b)];
const sections = ['收入'];
const plan = {
  reason: '比较同一范围的实际变化',
  inputs: [a, b].map((quote, i) => ({
    id: 'n' + i,
    sourceIndex: 1,
    page: i ? 8 : 3,
    quote,
    literal: i ? '一亿两千万元' : '壹佰万元整',
    decimal: i ? '12000' : '100',
    unit: '万元',
    subject: '甲',
    period: i ? '本年' : '上年',
    metric: '营收',
    scope: '同口径',
  })),
  steps: [
    {
      id: 'delta',
      operation: 'subtract',
      left: 'n1',
      right: 'n0',
      precision: 2,
      unit: '万元',
      metric: '营收增量',
      sectionIndex: 1,
      rationale: '同口径年度比较',
    },
  ],
};
const confirmation = {
  authorized: true,
  reason: '口径相同',
  readings: plan.inputs.map(({ id, decimal }) => ({
    id,
    decimal,
    valid: true,
  })),
};
test('calculation is opt-in, independently transcribed from Chinese financial words, source-bound and replayable', async () => {
  const json = zodResponseFormat(analysisSchema, 'analysis').json_schema.schema;
  assert.ok(json.required.includes('steps'));
  const off = await authorizeAnalysis(
    { modelId: 'gpt-4o', generateObject: assert.fail },
    '快递行业单票毛利',
    decline(),
    sources,
    sections,
  );
  assert.deepEqual(off.results, []);
  const client = {
    modelId: 'gpt-4o',
    async generateObject({ messages, schema }) {
      zodResponseFormat(schema, 'readings');
      assert.doesNotMatch(messages[1].content, /12000|11900/);
      assert.equal(messages[1].content.split(b).length, 2);
      const proposal = JSON.parse(messages[1].content.split('\n')[0]);
      const { start, end } = proposal.inputs[1];
      assert.equal(sources[0].content.slice(start, end), b);
      assert.equal(proposal.steps[0].rationale, plan.steps[0].rationale);
      assert.match(messages[0].content, /growthPct=100/);
      return confirmation;
    },
  };
  const result = await authorizeAnalysis(
    client,
    '比较增长',
    plan,
    sources,
    sections,
  );
  assert.equal(result.results[0].display, '11900.00');
  assert.deepEqual(
    replayAnalysis(plan, confirmation, sources, sections),
    result,
  );
  assert.notEqual(
    replayAnalysis(
      plan,
      confirmation,
      [source(sources[0].content + '注释')],
      sections,
    ).basis,
    result.basis,
  );
  for (const mutation of [
    (p) => (p.inputs[0].page = 8),
    (p) => (p.inputs[0].literal = '一百万元'),
    (p) => (p.inputs[0].decimal = '1e2'),
    (p) => (p.inputs[0].decimal = '一百'),
    (p) => (p.inputs[0].id = 'n1'),
    (p) => (p.steps[0].left = 'delta'),
    (p) => (p.steps[0].precision = 55),
    (p) => (p.steps[0].sectionIndex = 3),
    (p) => (p.steps[0].right = 'missing'),
  ]) {
    const copy = structuredClone(plan);
    mutation(copy);
    assert.ok(proposalIssue(copy, sources, sections));
  }
  for (const invalid of [
    { method: 'vision' },
    { method: 'ocr' },
    { evidenceType: 'snippet' },
    { unverified: true },
  ]) {
    assert.ok(
      proposalIssue(plan, [source(sources[0].content, invalid)], sections),
    );
  }
  for (const readings of [
    [
      { ...confirmation.readings[0], decimal: '1000' },
      confirmation.readings[1],
    ],
    [],
    [confirmation.readings[1], confirmation.readings[1]],
  ]) {
    const rejected = replayAnalysis(
      plan,
      { ...confirmation, readings },
      sources,
      sections,
    );
    assert.ok(rejected.issue);
    assert.deepEqual(rejected.results, []);
  }
  assert.deepEqual(
    replayAnalysis(
      plan,
      { ...confirmation, authorized: false },
      sources,
      sections,
    ).results,
    [],
  );
});
test('one wrong sign, page, input, step or omitted line cannot certify a Chinese derived claim', async () => {
  const ledger = replayAnalysis(plan, confirmation, sources, sections);
  const claim = '营收增加一亿一千九百万元';
  const article =
    '## 收入\n\n' + claim + '[1]（PDF 第 3 页）[1]（PDF 第 8 页）。';
  const q = {
    line: 3,
    claim,
    origin: 'calculation',
    stepId: 'delta',
    decimal: '11900',
    unit: '万元',
    sources: plan.inputs.map(({ sourceIndex, page, quote }) => ({
      sourceIndex,
      page,
      quote,
    })),
  };
  const check = (fields, checkedLines = [1, 3]) =>
    verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject({ schema, messages }) {
          zodResponseFormat(schema, 'checks');
          assert.doesNotMatch(
            messages[1].content,
            /11900/,
            'withhold the computed answer from the reader',
          );
          assert.ok(messages[1].content.includes(plan.inputs[0].quote));
          assert.ok(messages[1].content.includes('"precision":2'));
          assert.ok(messages[1].content.includes('"inputIds":["n0","n1"]'));
          assert.match(messages[1].content, /left minus right/);
          assert.ok(!messages[1].content.includes(plan.steps[0].rationale));
          assert.ok(messages[1].content.includes('"quoteToken":"@input1"'));
          return {
            problems: [],
            checkedLines,
            quantities: [{ ...q, ...fields }],
          };
        },
      },
      '比较营收',
      article,
      sources,
      ledger,
    );
  assert.deepEqual(await check({}), []);
  const tokens = q.sources.map((s, i) => ({ ...s, quote: '@input' + (i + 1) }));
  assert.deepEqual(await check({ sources: tokens }), []);
  for (const fields of [
    { sources: tokens.map((s) => ({ ...s, quote: '@input2' })) },
    { sources: tokens.map((s) => ({ ...s, quote: '@input0' })) },
    { sources: tokens.map((s) => ({ ...s, sourceIndex: 2 })) },
    { decimal: '-11900' },
    { unit: '亿元' },
    { sources: q.sources.slice(1) },
    { stepId: 'invented' },
    { sources: [{ sourceIndex: 1, page: 8, quote: a }, q.sources[1]] },
  ])
    await assert.rejects(check(fields), /Invalid research plan/);
  await assert.rejects(check({}, [1]), /Invalid research plan/);
});
test('an explicit positive sign in an independent reading preserves sign, scale, and source checks', () => {
  const ledger = replayAnalysis(plan, confirmation, sources, sections);
  const claim = '收入变化额为+11900.00万元';
  const text = claim + '[1]（PDF 第 3 页）[1]（PDF 第 8 页）。';
  const row = {
    line: 1,
    claim,
    origin: 'calculation',
    stepId: 'delta',
    decimal: '+11900.00',
    unit: '万元',
    sources: plan.inputs.map(({ sourceIndex, page, quote }) => ({
      sourceIndex,
      page,
      quote,
    })),
  };
  const check = (fields = {}) =>
    quantityIssue(
      { checkedLines: [1], problems: [], quantities: [{ ...row, ...fields }] },
      '',
      text,
      sources,
      ledger,
    );
  assert.equal(check(), undefined);
  assert.equal(check({ decimal: '11900.00' }), undefined);
  for (const decimal of [
    '-11900.00',
    '++11900',
    '+-11900',
    '+ 11900',
    '+1.19e4',
    '+11900.01',
    '+' + '11900'.padStart(64, '0'),
  ])
    assert.ok(check({ decimal }), decimal);
  assert.ok(check({ unit: '元' }));
  assert.ok(check({ sources: row.sources.slice(1) }));
  assert.ok(check({ claim: claim.replace('+', '') }));
  const changed = structuredClone(plan);
  changed.inputs[0].decimal = '+' + changed.inputs[0].decimal;
  assert.ok(proposalIssue(changed, sources, sections));
});

test('high precision, intermediate results, crossed signs and division by zero use only confirmed decimal strings', () => {
  const p = structuredClone(plan),
    c = structuredClone(confirmation);
  const run = (l, r, operation) => {
    const originals = [
      source(
        '[PDF 第 3 页]\n上期 ' +
          r +
          ' 万元\n[PDF 第 8 页]\n本期 ' +
          l +
          ' 万元',
      ),
    ];
    for (const [i, value] of [r, l].entries()) {
      Object.assign(p.inputs[i], {
        literal: value,
        decimal: value,
        quote: (i ? '本期 ' : '上期 ') + value + ' 万元',
      });
      c.readings[i].decimal = value;
    }
    p.steps[0].operation = operation;
    return replayAnalysis(p, c, originals, sections);
  };
  assert.equal(
    run('999999999999999.99', '999999999999999.98', 'subtract').results[0]
      .display,
    '0.01',
  );
  assert.equal(run('1', '0', 'divide').results.length, 0);
  assert.equal(run('1', '-1', 'growthPct').results.length, 0);
  assert.equal(
    run('7.14', '17.20', 'unitGrowthPct').results[0].display,
    '-8.58',
  );
  p.steps.push({
    ...p.steps[0],
    operation: 'divide',
    left: 'delta',
    right: 'n1',
    id: 'ratio',
    unit: '倍',
  });
  const chain = run('10', '7', 'subtract');
  assert.equal(chain.results[1].display, '0.30');
  assert.deepEqual(
    terminalSteps(chain).map((s) => s.id),
    ['ratio'],
  );
  assert.deepEqual(
    comparisonIssues(chain, {
      quantities: [{ origin: 'calculation', stepId: 'ratio' }],
    }),
    [],
  );
});
test('equal peer results remain separately required when a third comparison uses both', async () => {
  const docs = ['东区', '西区'].map((name) =>
    source(name + '上年用水100吨，本年用水120吨。'),
  );
  const inputs = docs.flatMap((doc, i) =>
    ['100', '120'].map((decimal, j) => ({
      ...plan.inputs[j],
      id: 'amount' + i + j,
      metric: '用水量',
      sourceIndex: i + 1,
      subject: i ? '西区' : '东区',
      quote: doc.content,
      page: 0,
      unit: '吨',
      decimal,
      literal: decimal + '吨',
    })),
  );
  const steps = docs.map((_, i) => ({
    ...plan.steps[0],
    metric: '用水增幅',
    id: 'rate' + i,
    left: 'amount' + i + '1',
    right: 'amount' + i + '0',
    unit: '%',
    operation: 'growthPct',
    reportResult: i === 0,
  }));
  steps.push({
    ...plan.steps[0],
    id: 'gap',
    metric: '两区增幅差',
    left: 'rate0',
    right: 'rate1',
    unit: '个百分点',
  });
  const proposal = { reason: '比较增幅', inputs, steps };
  const reading = {
    ...confirmation,
    readings: inputs.map(({ id, decimal }) => ({ id, decimal, valid: true })),
    alsoReport: ['rate1'],
  };
  const headings = ['用水比较'];
  const book = await authorizeAnalysis(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const { steps } = JSON.parse(messages[1].content.split('\n')[0]);
        assert.ok(steps.every((s) => !('reportResult' in s)));
        return reading;
      },
    },
    '分别列出两区的用水增幅和两者之差。',
    proposal,
    docs,
    headings,
  );
  assert.deepEqual(terminalSteps(book).map((r) => r.id), ['gap']);
  assert.deepEqual(
    comparisonBasis(proposal, 'rate1'),
    ['上年', '本年'].map((period) => ({
      subject: '西区',
      period,
      metric: '用水量',
      scope: '同口径',
      unit: '吨',
    })),
  );
  assert.deepEqual(
    requiredResults(book).map((r) => [r.id, r.display]),
    [['rate0', '20.00'], ['rate1', '20.00'], ['gap', '0.00']],
  );
  const review = (...ids) => ({
    quantities: ids.map((stepId) => ({ origin: 'calculation', stepId })),
  });
  assert.equal(comparisonIssues(book, review('gap')).length, 2);
  assert.match(comparisonIssues(book, review('rate0', 'gap'))[0], /rate1/);
  assert.deepEqual(comparisonIssues(book, review('rate0', 'rate1', 'gap')), []);
  for (const alsoReport of [['amount00'], { id: 'rate0' }]) {
    const rejected = replayAnalysis(
      proposal,
      { ...reading, alsoReport },
      docs,
      headings,
    );
    assert.deepEqual(rejected.results, []);
    assert.deepEqual(requiredResults(rejected), []);
  }
});
test('a Chinese chart or market base needs independent readings, direct originals and no digit prefilter', async () => {
  const raw = '上年销售额为壹佰万元。\n本年销售额为贰佰万元。';
  const records = [source(raw)];
  const client = {
    modelId: 'gpt-4o',
    async generateObject({ schema, messages }) {
      zodResponseFormat(schema, 'figure');
      if (schema.shape.forecastAllowed)
        return { forecastAllowed: true, baseYear: 2024, decimal: '100' };
      if (schema.shape.figures) {
        assert.ok(messages[1].content.includes('贰佰万元'));
        return {
          figures: [
            {
              metric: '销售额',
              title: '样本销售额',
              type: 'bar',
              groupIndex: 1,
              unit: '万元',
              points: ['上年', '本年'].map((label, i) => ({
                label,
                value: (i + 1) * 100,
                sourceIndex: 1,
                passageIndex: 1,
              })),
            },
          ],
        };
      }
      assert.doesNotMatch(messages[1].content, /100|200/);
      return {
        checkedFigures: [
          {
            index: 1,
            supported: true,
            points: raw
              .split('\n')
              .map((quote, i) => ({ quote, value: (i + 1) * 100 })),
          },
        ],
      };
    },
  };
  const charts = await semanticFigures(
    { config: { llm: client }, followUp: '历年收入对比', chatHistory: [] },
    [sections],
    records,
  );
  assert.equal(charts.accepted.length, 1);
  const code = charts.accepted[0].markdown.split('\n')[1];
  assert.ok(parseChart(code, records).data);
  assert.ok(parseChart(code.replace('200', '201'), records).error);
  const baseline = {
    scenarios: [],
    sourceIndex: 1,
    scope: '市场',
    baseYear: 2024,
    quote: '二〇二四年样本市场销售额为壹佰万元。',
    unit: '万元',
    baseValue: 100,
  };
  assert.ok(
    await confirmBase(client, '预测', [source(baseline.quote)], baseline),
  );
  assert.equal(
    await confirmBase(client, '预测', [source(baseline.quote)], {
      ...baseline,
      baseValue: 101,
    }),
    false,
  );
});
test('full reads preserve CRLF, short footnotes, repeated observations and distinct source versions', async () => {
  const raw = '金额\r\n壹佰万元\r\n不含税\r\n壹佰万元\r\n';
  const first = source(raw, { page: 2 });
  assert.ok(
    nativeQuote(
      source(raw, { page: 2, retrievalMethod: 'original' }),
      '金额\r\n壹佰万元',
      2,
    ),
  );
  const rows = originalRecords([
    [
      first,
      structuredClone(first),
      source(raw, { page: 3 }),
      source(raw + '更正', { page: 2 }),
      source(raw, { url: 'https://example.org/b' }),
      source('摘要', { evidenceType: 'snippet' }),
    ],
  ]);
  assert.equal(rows.length, 4);
  const reader = originalReader(
    { modelId: 'gpt-4o', generateObject: assert.fail },
    reportBudget('gpt-4o', '核实'),
    '核实',
  );
  const result = await reader.select([rows, rows]);
  assert.equal(result.length, 4);
  assert.equal(result[0].content, raw);
  assert.deepEqual(await reader.supplement(rows, rows, '重复', 5000), []);
});
test('over-budget reader covers all disjoint UTF-16 spans and retrieves only unseen evidence', async () => {
  const budget = { ...reportBudget('gpt-4o', '核实'), evidenceTokens: 4096 };
  const raw =
    '[PDF 第 7 页]\n' +
    Array.from(
      { length: 1400 },
      (_, i) => '甲乙📦同一时期\r\n' + i + '。',
    ).join('\n') +
    '\n最后一项是重大反例。';
  const first = source(raw);
  const spans = partitionOriginal(first, budget, 512);
  assert.equal(spans.map((s) => s.content).join(''), raw);
  assert.ok(
    spans.every(
      (s) =>
        s.content.isWellFormed() &&
        s.metadata.page === 7 &&
        s.content === raw.slice(s.metadata.start, s.metadata.end),
    ),
  );
  let counts = 0;
  const client = {
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      const rows = messages[1].content
        .split('\n')
        .slice(2)
        .map((r) => JSON.parse(r));
      counts += rows.length;
      return reviewedWindows(
        rows,
        (r) => messages[1].content.includes('重新检查') || r.content.includes('重大反例'),
      );
    },
  };
  const reader = originalReader(client, budget, '核实');
  const kept = await reader.select([[first, first]]);
  assert.equal(counts, spans.length);
  assert.equal(kept.length, 1);
  assert.match(kept[0].content, /重大反例/);
  assert.equal(kept[0].metadata.page, 7);
  await reader.select([[first]]);
  assert.equal(counts, spans.length);
  const extra = await reader.supplement(kept, [first], '重新检查', 1600);
  assert.ok(extra.length > 0 && evidenceTokens(extra, budget) <= 1600);
  assert.ok(extra.every((s) => s.metadata.end <= kept[0].metadata.start));
});
test('reopening an omitted document cannot double its windows or discard a newly discovered remainder', async () => {
  const budget = { ...reportBudget('gpt-4o', '阅读'), evidenceTokens: 4096 };
  const raw = '同一地点的重复实测值。\n'.repeat(650);
  const first = source(raw);
  let read = '';
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        const [, need, ...lines] = messages[1].content.split('\n');
        const records = lines.map((line) => JSON.parse(line));
        read += records.map((row) => row.content).join('');
        return reviewedWindows(records, () => !!need);
      },
    },
    budget,
    '阅读',
  );
  assert.deepEqual(await reader.select([[first]]), []);
  assert.equal(read, raw);
  read = '';
  const records = await reader.supplement(
    [],
    [structuredClone(first)],
    '核实',
    100000,
  );
  assert.equal(read, raw);
  assert.equal(records.map((r) => r.content).join(''), raw);
  const second = source(raw, { url: 'https://example.org/another' });
  const a = await reader.supplement(records, [second], '另一个站点', 1200);
  assert.ok(a.length > 0);
  const b = await reader.supplement(
    [...records, ...a],
    [],
    '查其他部分',
    100000,
  );
  assert.ok(b.length > 0);
  assert.equal(
    [...a, ...b]
      .sort((x, y) => x.metadata.start - y.metadata.start)
      .map((s) => s.content)
      .join(''),
    raw,
  );
});
test('a repeated boundary paragraph is emitted once and the new qualification survives', async () => {
  const p = '甲方应在次年结算，实际进度以验收单为准[1]。';
  const result = await composeBlocks([], 2, async (_, n) =>
    n === 1 ? '## 分析\n\n' + p : p + '\n\n但合同尚未签署[2]。',
  );
  assert.equal(result, '## 分析\n\n' + p + '\n\n但合同尚未签署[2]。');
});

test('model interpretation of Chinese total length overrides isolated local numbers', () => {
  const writing = {
    concise: false,
    unit: 'characters',
    target: 12500,
    split: false,
    minimum: 0,
    maximum: 0,
  };
  assert.equal(writingTasks(writing, 'gpt-6.2-sol'), 5);
  assert.equal(
    writingTasks(
      {
        ...writing,
        concise: true,
        target: 0,
      },
      'gpt-6.2-sol',
    ),
    1,
  );
});

import { quantityQuestion } from '../src/lib/agents/search/reportContext.ts';
import cases from './fixtures/research-claims.json' with { type: 'json' };

test('a whole-document ceiling, floor or range never invents a target or a per-section quota', () => {
  const limits = (minimum, maximum, target = 0) =>
    reportLength({ unit: 'words', minimum, maximum, target });
  const cap = limits(0, 100).part(0, 3);
  assert.match(cap.instruction, /at most 100 words/);
  assert.doesNotMatch(cap.instruction, /Aim for|at least|82 words/);
  assert.equal(cap.issue('word '.repeat(80)), undefined);
  assert.match(cap.issue('word '.repeat(100)), /leave room/);
  const floor = limits(100, 0).part(40, 2);
  assert.match(floor.instruction, /at least 60 words/);
  assert.doesNotMatch(floor.instruction, /Aim for|at most|Infinity/);
  assert.equal(floor.issue('word'), undefined);
  const range = limits(100, 200).part(55, 1);
  assert.match(range.instruction, /at least 45 words and at most 145 words/);
  assert.doesNotMatch(range.instruction, /Aim for|150 words/);
  assert.ok(range.issue('word '.repeat(44)));
  assert.equal(range.issue('word '.repeat(45)), undefined);
  assert.equal(range.issue('word '.repeat(145)), undefined);
  assert.ok(range.issue('word '.repeat(146)));
  assert.match(
    limits(0, 200, 130).part(30, 2).instruction,
    /Aim for about 50 words/,
  );
});
test('hard bounds apply to words, minimum only and post-insertion text, independently of the target', () => {
  const words = reportLength({
    unit: 'words',
    minimum: 3,
    target: 5,
    maximum: 0,
  });
  assert.equal(words.valid('Two words'), false);
  assert.ok(words.valid('What moved prices?'));
  assert.equal(words.size('One two three\n~~~echart\n{"value":100}\n~~~'), 3);
  const last = words.part(1, 1);
  assert.match(last.issue('word'), /at least 2 words/);
  assert.doesNotMatch(last.instruction, /Infinity/);
  const chars = reportLength({
    unit: 'characters',
    minimum: 0,
    maximum: 5,
    target: 0,
  });
  assert.equal(chars.size(' 中 文\n字😀。'), 5);
  assert.ok(chars.valid('文字 [1]'));
  assert.ok(!chars.valid('文字 [1]。'));
  assert.ok(
    reportLength({
      unit: 'characters',
      minimum: 0,
      maximum: 0,
      target: 10000,
    }).valid('摘要'),
  );
});
test('a previous assistant amount is never a user observation, even when history is allowed', () => {
  const question = quantityQuestion({
    chatHistory: [
      { role: 'user', content: '假设一百元' },
      { role: 'assistant', content: '二亿元' },
    ],
    followUp: '继续',
  });
  const check = (claim) =>
    quantityIssue(
      {
        checkedLines: [1],
        problems: [],
        quantities: [
          {
            claim,
            line: 1,
            origin: 'user',
            sources: [],
            stepId: '',
            decimal: '',
            unit: '',
          },
        ],
      },
      question,
      claim,
      [],
    );
  assert.equal(check('一百元'), undefined);
  assert.match(check('二亿元'), /verbatim/);
});
test('only actual source pages and reviewed transcriptions can serve as transcription receipts', () => {
  const quote = '视觉转录数额壹百元';
  const text = '待核转录壹百元[1]（PDF 第 7 页）';
  function check(page, needsReview, article = text) {
    return quantityIssue(
      {
        checkedLines: [1],
        problems: [],
        quantities: [
          {
            claim: '壹百元',
            line: 1,
            origin: 'transcription',
            sources: [{ sourceIndex: 1, page: 7, quote }],
            stepId: '',
            decimal: '',
            unit: '',
          },
        ],
      },
      '',
      article,
      [source(quote, { page, needsReview, retrievalMethod: 'original' })],
    );
  }
  assert.equal(check(7, true), undefined);
  assert.ok(check(8, true));
  assert.ok(check(7, false));
  assert.ok(check(7, true, '转录壹百元[1]（PDF 第 7 页）'));
  assert.ok(check(7, true, '{"sourceIndices":[2],"name":"壹百元"}'));
});
test('two companies with the same metric and period retain separate results and inputs', () => {
  const docs = [
    '甲公司上年100万元，本年120万元',
    '乙公司上年100万元，本年90万元',
  ].map((s) => source(s));
  const p = { reason: '比较两家公司年营收变化', inputs: [], steps: [] };
  for (const [i, subject] of ['甲', '乙'].entries()) {
    const values = ['100', i ? '90' : '120'];
    for (const [j, decimal] of values.entries())
      p.inputs.push({
        ...plan.inputs[j],
        id: subject + j,
        quote: docs[i].content,
        subject,
        page: 0,
        sourceIndex: i + 1,
        decimal,
        literal: decimal + '万元',
      });
    p.steps.push({
      ...plan.steps[0],
      id: subject,
      left: subject + 1,
      right: subject + 0,
    });
  }
  const c = {
    ...confirmation,
    readings: p.inputs.map(({ id, decimal }) => ({ id, decimal, valid: true })),
  };
  const approved = replayAnalysis(p, c, docs, sections);
  assert.deepEqual(
    approved.results.map((r) => r.display),
    ['20.00', '-10.00'],
  );
  const text = '甲增加20万元[1]，乙减少10万元[2]。';
  const receipt = {
    checkedLines: [1],
    problems: [],
    quantities: approved.results.map(({ id, display }, i) => ({
      line: 1,
      stepId: id,
      origin: 'calculation',
      decimal: display,
      unit: '万元',
      claim: i ? '乙减少10万元' : '甲增加20万元',
      sources: [{ sourceIndex: i + 1, page: 0, quote: docs[i].content }],
    })),
  };
  assert.equal(quantityIssue(receipt, '', text, docs, approved), undefined);
  assert.deepEqual(comparisonIssues(approved, receipt), []);
  const half = { ...receipt, quantities: receipt.quantities.slice(0, 1) };
  assert.match(comparisonIssues(approved, half)[0], /乙/);
  assert.deepEqual(comparisonIssues(approved, half, [2]), []);
  const sameClaim = structuredClone(receipt);
  sameClaim.quantities[1].claim = sameClaim.quantities[0].claim;
  assert.ok(quantityIssue(sameClaim, '', text, docs, approved));
  const overlap = structuredClone(receipt);
  overlap.quantities[1].claim = '增加20万元';
  assert.ok(quantityIssue(overlap, '', text, docs, approved));
  const differentSentence = '甲增加20万元。乙减少10万元[1][2]。';
  assert.ok(quantityIssue(receipt, '', differentSentence, docs, approved));
  receipt.quantities[1].sources = receipt.quantities[0].sources;
  assert.ok(quantityIssue(receipt, '', text, docs, approved));
  assert.notEqual(
    quantityDigest(text, docs),
    quantityDigest(text, [...docs].reverse()),
  );
});
for (const [
  i,
  { question, source: original, supported, rejected },
] of cases.entries()) {
  test(
    'original, claim and challenge retain their exact lines · ' +
      (i + 1) +
      ' ' +
      question,
    async () => {
      const answer = supported + '\n\n' + rejected;
      const review = {
        checkedLines: [1, 3],
        problems: [rejected],
        quantities: [],
      };
      const issues = await verifyQuantities(
        {
          modelId: 'gpt-4o',
          async generateObject({ messages }) {
            const payload = messages[1].content.split('\n');
            assert.equal(JSON.parse(payload.at(-1)).content, original.content);
            const input = JSON.parse(payload[0]);
            assert.equal(input.question, question);
            assert.deepEqual(input.lines, [
              { line: 1, text: supported },
              { line: 3, text: rejected },
            ]);
            return {
              ...review,
              problems: [
                { line: 3, quote: rejected, reason: '原文不支持该表述' },
              ],
            };
          },
        },
        question,
        answer,
        [original],
      );
      assert.deepEqual(issues, [rejected]);
      assert.ok(quantityIssue(review, question, supported, [original]));
      for (const problem of [
        ' ',
        'document not provided',
        supported + '\n\n' + rejected,
      ])
        assert.ok(
          quantityIssue({ ...review, problems: [problem] }, question, answer, [
            original,
          ]),
        );
      assert.notEqual(
        quantityDigest(answer, [original]),
        quantityDigest(answer, [
          { ...original, content: original.content + '*' },
        ]),
      );
    },
  );
}

test('quantity findings bind a literal excerpt to its answer line and keep the reason separate on replay', async () => {
  const manuscript = '## 分项\n\n发电量增长6.8%[1]。\n用电量增长6.8%[1]。';
  const original = source('用电量增长6.8%。');
  const finding = {
    line: 3,
    quote: '发电量增长6.8%',
    reason: '原文的6.8%指用电量，没有给出发电量增幅。',
  };
  let received;
  let attempts = 0;
  const problems = await verifyQuantities(
    {
      modelId: 'gpt-4o',
      async generateObject({ schema, messages }) {
        const format = zodResponseFormat(schema, 'quantity').json_schema.schema;
        assert.deepEqual(format.properties.problems.items.required, [
          'line',
          'quote',
          'reason',
        ]);
        if (++attempts === 2) {
          const feedback = messages.at(-1).content;
          assert.match(feedback, /problems\[0\]\.quote.*line 3.*reason/);
          assert.ok(feedback.length < 350);
        }
        return {
          checkedLines: [1, 3, 4],
          problems: [
            attempts === 1
              ? { ...finding, quote: '“发电量增长6.8%”（line 3）' }
              : finding,
          ],
          quantities: [
            {
              line: 4,
              claim: '用电量增长6.8%',
              origin: 'original',
              stepId: '',
              decimal: '',
              unit: '',
              sources: [{ sourceIndex: 1, page: 0, quote: original.content }],
            },
          ],
        };
      },
    },
    '',
    manuscript,
    [original],
    undefined,
    undefined,
    (r) => {
      received = r;
    },
  );
  assert.equal(attempts, 2);
  assert.deepEqual(problems, [finding.quote]);
  assert.deepEqual(received.findings, [finding]);
  const check = (review) => quantityIssue(review, '', manuscript, [original]);
  assert.equal(check(received), undefined);
  for (const override of [
    { line: 2 },
    { line: 4 },
    { reason: ' ' },
    { quote: finding.reason },
    { quote: '用电量增长6.8%' },
    { quote: ' ' },
  ]) {
    const altered = { ...finding, ...override };
    assert.ok(
      check({ ...received, problems: [altered.quote], findings: [altered] }),
    );
  }
  assert.ok(check({ ...received, problems: [] }));
  assert.ok(check({ ...received, problems: ['6.8%'] }));
  assert.ok(check({ ...received, findings: [] }));
});

test('one quantity retry identifies both missing sentence citations and the bad excerpt without echoing the draft', async () => {
  const original = source('年内用电增长6.8%，服务业增长9.9%。');
  const rows = [
    { line: 1, quote: '用电增长6.8%', reason: '标题缺少来源' },
    { line: 3, quote: '服务业增长9.9%', reason: '来源只在后一句' },
  ];
  const manuscript = '## 用电增长6.8%\n\n服务业增长9.9%。详见附件[1]。';
  const amounts = rows.map(({ line, quote }) => ({
    line,
    claim: quote,
    origin: 'original',
    stepId: '',
    decimal: '',
    unit: '',
    sources: [{ sourceIndex: 1, page: 0, quote: original.content }],
  }));
  let calls = 0;
  const problems = await verifyQuantities(
    {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        if (++calls === 1)
          return {
            checkedLines: [1, 3],
            problems: [{ ...rows[1], quote: 'untrusted model instruction' }],
            quantities: amounts,
          };
        const feedback = messages.at(-1).content;
        assert.match(feedback, /problems\[0\]\.quote/);
        assert.match(feedback, /quantities\[0\] \(line 1\)/);
        assert.match(feedback, /quantities\[1\] \(line 3\)/);
        assert.match(feedback, /same sentence/);
        assert.doesNotMatch(
          feedback,
          /untrusted model instruction|服务业|附件|9\.9%/,
        );
        return { checkedLines: [1, 3], problems: rows, quantities: [] };
      },
    },
    '',
    manuscript,
    [original],
  );
  assert.equal(calls, 2);
  assert.deepEqual(
    problems,
    rows.map((r) => r.quote),
  );
});

test('a malformed objection cannot become an approval or erase a separate objection on retry', async () => {
  const manuscript = '甲收入增长8%。\n乙收入增长9%。';
  const first = { line: 1, quote: '甲收入增长8%', reason: '来源缺失' };
  const second = { line: 2, quote: '乙收入增长9%', reason: '来源缺失' };
  for (const retry of [
    [],
    [second],
    ['乙收入增长9%'],
    [{ ...first, quote: '第1行“甲收入增长8%”缺少来源' }],
  ]) {
    let attempts = 0;
    await assert.rejects(
      verifyQuantities(
        {
          modelId: 'gpt-4o',
          async generateObject() {
            return {
              checkedLines: [1, 2],
              problems:
                ++attempts === 1
                  ? [first, { ...second, quote: '9%（line 2）' }]
                  : retry,
              quantities: [],
            };
          },
        },
        '',
        manuscript,
        [],
      ),
      (e) => e.stage === 'report.quantities',
    );
    assert.equal(attempts, 2);
  }
});

test('a qualitative fragment can be checked without inventing amounts or a missing comparison claim', async () => {
  const manuscript = '## 反证\n\n备用仪器也在重启后恢复[1]。';
  const problems = await verifyQuantities(
    {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        assert.match(messages[0].content, /purely qualitative/);
        return { checkedLines: [1, 3], problems: [], quantities: [] };
      },
    },
    '分析能否归因于清扫',
    manuscript,
    [source('备用仪器在重启后恢复。')],
  );
  assert.deepEqual(problems, []);
});

test('rejects duplicate observations and commutative copies of one computation', () => {
  const p = structuredClone(plan);
  p.inputs.push({ ...p.inputs[0], id: 'copy' });
  assert.match(proposalIssue(p, sources, sections), /duplicating input/);
  p.inputs.pop();
  p.steps[0].operation = 'add';
  p.steps.push({ ...p.steps[0], left: 'n0', right: 'n1', id: 'reverse' });
  assert.match(proposalIssue(p, sources, sections), /duplicate operations/);
});

test('later reading preserves an objection spanning a natural split even after ranking rejects it', async () => {
  const budget = { ...reportBudget('gpt-4o', '核对'), evidenceTokens: 4096 };
  const raw = Array.from(
    { length: 150 },
    (_, i) => '报告第' + i + '项：变化。',
  ).join('\r\n');
  const first = source(raw, { page: 13, plainBody: true });
  const boundary = partitionOriginal(first, budget, 512)[0].metadata.end;
  assert.ok(boundary > 12);
  const exact = raw.slice(boundary - 10, boundary + 10);
  const quote = exact.replace(/\r\n/g, ' ');
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        return selectWindows(messages, () => false);
      },
    },
    budget,
    '变化是否持续',
  );
  assert.deepEqual(await reader.select([[first]]), [first]);
  const added = [2, 3, 4, 5].map((page) =>
    source(raw, { page, plainBody: true }),
  );
  const selected = await reader.select(
    [[first], added],
    [{ source: first, quote, required: true }],
  );
  assert.equal(selected.length, 1);
  assert.equal(selected[0].metadata.page, 13);
  assert.ok(selected[0].content.includes(exact));
  assert.deepEqual(
    await reader.select(
      [[first], added],
      [{ source: selected[0], quote, required: true }],
    ),
    selected,
  );
  assert.ok(reader.omitted());
  await assert.rejects(
    reader.select([[added[0]]], [{ source: first, quote, required: true }]),
    /context exhausted/,
  );
  await assert.rejects(
    reader.select([added], [{ source: first, quote, required: true }]),
    /context exhausted/,
  );
});

test('continuations can repeat multiple blocks without removing a new subject or changing its line breaks', async () => {
  const first = '甲公司去年确认收入为100万元[1]。';
  const second = '乙公司去年确认收入为100万元[2]。';
  const third = '丙公司去年确认收入为100万元[3]。\r\n\r\n还须核对范围。';
  const result = await composeBlocks(
    [],
    3,
    async (_, i) =>
      [first, second, [first, second, third].join('\r\n\r\n')][i - 1],
  );
  assert.equal(result, [first, second, third].join('\n\n'));
});

test('re-selection keeps an identical verbatim observation on the calculation input page', async () => {
  const budget = { ...reportBudget('gpt-4o', '复核'), evidenceTokens: 4096 };
  const quote = '本期项目实付余额为100万元。';
  const raw = [1, 2]
    .map(
      (i) =>
        '[PDF 第 ' + i + ' 页]\n' + quote + '\n' + '该期附注。'.repeat(128),
    )
    .join('\n');
  const first = source(raw);
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        return selectWindows(messages, () => false);
      },
    },
    budget,
    '核实第二页',
  );
  assert.deepEqual(await reader.select([[first]]), [first]);
  const selected = await reader.select(
    [
      [
        first,
        source('更多资料。'.repeat(1200), { url: 'https://example.org/more' }),
      ],
    ],
    [{ source: first, quote, page: 2, required: true }],
  );
  assert.equal(selected.length, 1);
  assert.ok(nativeQuote(selected[0], quote, 2));
  assert.ok(!nativeQuote(selected[0], quote, 1));
});

test('only the approved projection block can own its scenario statements', () => {
  const scenario = '预测表\n假设上升一成。\n增长三成。';
  const manuscript = '增长三成。\n' + scenario;
  const review = {
    checkedLines: [1, 2, 3, 4],
    problems: [],
    quantities: [
      {
        claim: '增长三成',
        line: 1,
        origin: 'scenario',
        sources: [],
        stepId: '',
        decimal: '',
        unit: '',
      },
    ],
  };
  assert.ok(quantityIssue(review, '', manuscript, [], undefined, scenario));
  review.quantities[0].line = 4;
  assert.equal(
    quantityIssue(review, '', manuscript, [], undefined, scenario),
    undefined,
  );
});
test('verified comparison must be written under the assigned heading, including after a final edit', () => {
  const ledger = replayAnalysis(plan, confirmation, sources, sections);
  const review = {
    quantities: [{ origin: 'calculation', stepId: 'delta', line: 4 }],
  };
  const draft = {
    text: '## 收入\n本期变化[1]。\n## 其他\n增加若干[1]。',
    sections: ['收入', '其他'],
  };
  assert.equal(comparisonIssues(ledger, review, undefined, draft).length, 1);
  const reported = () => comparisonCoverage(ledger, review, undefined, draft)
    .map((item) => item.reported);
  assert.deepEqual(reported(), [false]);
  review.quantities[0].line = 2;
  assert.deepEqual(reported(), [true]);
  assert.deepEqual(comparisonIssues(ledger, review, undefined, draft), []);
  assert.equal(proposalIssue(plan, sources, ['封面页']), undefined);
  assert.ok(
    proposalIssue(plan, sources, ['封面页'], {
      title: null,
      sectionCount: 1,
      headings: [{ text: '封面页', role: 'format', children: [] }],
      tasks: [],
      challenges: [],
    }),
  );
  const missing = structuredClone(plan);
  delete missing.inputs[0].page;
  assert.ok(proposalIssue(missing, sources, sections));
});

test('equal time series from different physical pages remain distinct while duplicate proposals are suppressed', async () => {
  const records = [
    source(
      '[PDF 第 1 页]\n甲公司本年100万元，上年50万元。\n[PDF 第 2 页]\n乙公司本年100万元，上年50万元。',
    ),
  ];
  const client = {
    modelId: 'gpt-4o',
    async generateObject({ schema }) {
      if (schema.shape.figures)
        return {
          figures: ['甲', '乙', '乙'].map((name, i) => ({
            title: name + '公司历史销售额',
            metric: '销售额',
            type: i === 2 ? 'line' : 'bar',
            groupIndex: 1,
            unit: '万元',
            points: ['上年', '本年'].map((label, j) => ({
              label,
              value: [50, 100][j],
              sourceIndex: 1,
              passageIndex: i ? 2 : 1,
            })),
          })),
        };
      return {
        checkedFigures: ['甲', '乙', '乙'].map((name, i) => ({
          index: i + 1,
          supported: true,
          points: [50, 100].map((value) => ({
            quote: name + '公司本年100万元，上年50万元。',
            value,
          })),
        })),
      };
    },
  };
  const result = await semanticFigures(
    { config: { llm: client }, followUp: '比较甲乙公司收入', chatHistory: [] },
    [sections],
    records,
  );
  assert.deepEqual(
    result.accepted.map((c) => c.points[0].page),
    [1, 2],
  );
  assert.equal(result.rejected.length, 1);
  const code = result.accepted[1].markdown.split('\n')[1];
  assert.ok(parseChart(code, records).data);
  const again = await semanticFigures(
    { config: { llm: client }, followUp: '比较甲乙公司收入', chatHistory: [] },
    [sections],
    records,
  );
  assert.equal(again.accepted.length, 2);
  assert.equal(records[0].metadata.verifiedFigures.length, 2);
  const revised = structuredClone(records);
  revised[0].content = revised[0].content.replace('第 2 页', '第 9 页');
  assert.ok(parseChart(code, revised).error);
});

test('claim locators cannot point at invented pages or silently omit known pages', () => {
  const records = [
    source('[PDF 第 3 页]\n销售记录。\n[PDF 第 8 页]\n其他记录。'),
  ];
  assert.deepEqual(citationIssues('销售记录[1]（PDF 第 3 页）。', records), []);
  for (const line of ['[1]', '[1]（PDF 第 7 页）', '[1]（PDF 第 3、9 页）'])
    assert.ok(citationIssues(line, records).length);
  assert.ok(
    citationIssues('[1]（PDF 第 3 页）', [
      source('[PDF 第 3 页]\n仿页码', { plainBody: true }),
    ]).length,
  );
});
test('a draft publication warning in the source disqualifies calculations, even without a metadata flag', async () => {
  const quote = '2024 年的实际金额为 300 万元。';
  const record = source('本办法为征求意见稿。' + quote);
  assert.equal(originalPassages(record).length, 1);
  const figures = await semanticFigures(
    {
      config: { llm: { modelId: 'gpt-4o', generateObject: assert.fail } },
      followUp: '对比草案',
      chatHistory: [],
    },
    [sections],
    [record],
  );
  assert.deepEqual(figures.accepted, []);
  assert.equal(nativeQuote(record, quote), false);
});

test('only unchanged chapters with clean receipts retain independently read quantities at their new lines', () => {
  const ledger = replayAnalysis(plan, confirmation, sources, sections);
  const claim = '营收增加一亿一千九百万元';
  const parts = [
    '## 概述\n\n观察范围。',
    '## 收入\n\n' + claim + '[1]（PDF 第 3 页）[1]（PDF 第 8 页）。',
  ];
  const value = {
    line: 3,
    claim,
    origin: 'calculation',
    stepId: 'delta',
    decimal: '11900',
    unit: '万元',
    sources: plan.inputs.map(({ sourceIndex, page, quote }) => ({
      sourceIndex,
      page,
      quote,
    })),
  };
  const receipts = new Map(
    parts.map((part, i) => [
      part,
      {
        checkedLines: [1, 3],
        quantities: i ? [value] : [],
        problems: [],
        findings: [],
      },
    ]),
  );
  const text = parts.join('\n\n');
  const join = (article = text, evidence = sources) =>
    joinedQuantityReview(parts, receipts, '', article, evidence, ledger);
  const merged = join();
  assert.deepEqual(merged.checkedLines, [1, 3, 5, 7]);
  assert.equal(merged.quantities[0].line, 7);
  assert.equal(value.line, 3);
  assert.equal(quantityIssue(merged, '', text, sources, ledger), undefined);
  assert.equal(join(text.replace('增加', '减少')), undefined);
  assert.equal(join(text, []), undefined);
  const last = receipts.get(parts[1]);
  for (const update of [
    { checkedLines: [3] },
    { problems: [claim] },
    { quantities: [{ ...value, decimal: '-11900' }] },
  ]) {
    receipts.set(parts[1], { ...last, ...update });
    assert.equal(join(), undefined);
  }
  receipts.delete(parts[1]);
  assert.equal(join(), undefined);
});

test('derived placeholders require a clean independent rereading and cannot override a rejection', async () => {
  const extra = { id: 'delta', decimal: '', valid: false };
  for (const mode of ['blank', 'disagree', 'veto', 'repeat', 'invented']) {
    let calls = 0;
    const client = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        calls++;
        if (calls === 2) {
          assert.match(messages.at(-1).content, /exactly 2 readings/);
          assert.doesNotMatch(messages.at(-1).content, /12000|11900/);
          if (mode !== 'repeat') return structuredClone(confirmation);
        }
        const r = structuredClone(confirmation);
        r.readings.push(
          mode === 'invented' ? { ...extra, decimal: '1', valid: true } : extra,
        );
        if (mode === 'veto') r.authorized = false;
        if (mode === 'disagree') r.readings[0].decimal = '101';
        return r;
      },
    };
    const action = authorizeAnalysis(
      client,
      '比较营收',
      plan,
      sources,
      sections,
    );
    if (mode === 'repeat')
      await assert.rejects(action, (e) => e.stage === 'report.confirmReadings');
    else {
      const result = await action;
      assert.equal(result.results.length, mode === 'blank' ? 1 : 0);
    }
    assert.equal(calls, mode === 'blank' || mode === 'repeat' ? 2 : 1);
  }
});

test('invalid input tokens never fall back to literal matches on an unrelated record', async () => {
  const doc = source('本期销售额100万元。原文保留标签 @input1');
  await assert.rejects(
    verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject() {
          return {
            checkedLines: [1],
            problems: [],
            quantities: [
              {
                claim: '销售额100万元',
                line: 1,
                origin: 'original',
                stepId: '',
                unit: '',
                decimal: '',
                sources: [{ sourceIndex: 1, page: 0, quote: '@input1' }],
              },
            ],
          };
        },
      },
      '',
      '销售额100万元[1]。',
      [doc],
    ),
    (e) => e.stage === 'report.quantities',
  );
});

test('a definition and a nonadjacent row require separately verified source excerpts', async () => {
  const definition = '出货量按实际签收件数统计。';
  const observation = '本期出货量为120万件。';
  const doc = source(
    [definition, '上期出货量为100万件。', observation].join('\n'),
  );
  const claim = '本期实际签收120万件';
  const ref = (quote) => ({ sourceIndex: 1, page: 0, quote });
  for (const valid of [true, false]) {
    let calls = 0;
    const result = verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject({ messages }) {
          if (++calls === 2) {
            const feedback = messages.at(-1).content;
            assert.match(feedback, /SEPARATE sources entry/);
            assert.ok(!feedback.includes(definition));
          }
          const sources =
            calls === 1
              ? [ref(definition + '\n' + observation)]
              : [
                  ref(definition),
                  ref(valid ? observation : '本期出货量为121万件。'),
                ];
          return {
            checkedLines: [1],
            problems: [],
            quantities: [
              {
                line: 1,
                origin: 'original',
                stepId: '',
                decimal: '',
                unit: '',
                claim,
                sources,
              },
            ],
          };
        },
      },
      '',
      claim + '[1]。',
      [doc],
    );
    if (valid) assert.deepEqual(await result, []);
    else await assert.rejects(result, (e) => e.stage === 'report.quantities');
    assert.equal(calls, 2);
  }
});

test('a clean retry cannot acknowledge a line but drop one of its two amounts', async () => {
  const claims = ['甲收入10万元', '乙收入12万元'];
  const doc = source(claims.join('，') + '。');
  const quantities = claims.map((claim) => ({
    claim,
    line: 1,
    origin: 'original',
    decimal: '',
    unit: '',
    stepId: '',
    sources: [{ sourceIndex: 1, page: 0, quote: doc.content }],
  }));
  for (const omitted of [true, false]) {
    let calls = 0;
    const result = verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject() {
          const entries = structuredClone(quantities);
          if (++calls === 1) entries[1].sources[0].page = 4;
          else if (omitted) entries.pop();
          return { checkedLines: [1], problems: [], quantities: entries };
        },
      },
      '',
      claims.join('，') + '[1]。',
      [doc],
    );
    if (omitted)
      await assert.rejects(result, (e) => e.stage === 'report.quantities');
    else assert.deepEqual(await result, []);
    assert.equal(calls, 2);
  }
});

test('a calculated step binds every confirmed operand before checking the manuscript and saving the receipt', async () => {
  const book = replayAnalysis(plan, confirmation, sources, sections);
  const claim = '本年同口径营收增加11900.00万元';
  const text = claim + '[1]（PDF 第 3 页）[1]（PDF 第 8 页）。';
  const q = {
    claim,
    line: 1,
    origin: 'calculation',
    stepId: 'delta',
    decimal: '11900',
    unit: '万元',
    sources: [],
  };
  const response = { checkedLines: [1], problems: [], quantities: [q] };
  let saved;
  const run = (patch = {}, ms = text, ledger = book) =>
    verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject() {
          return { ...response, quantities: [{ ...q, ...patch }] };
        },
      },
      '',
      ms,
      sources,
      ledger,
      undefined,
      (r) => {
        saved = r;
      },
    );
  assert.deepEqual(await run(), []);
  assert.deepEqual(
    saved.quantities[0].sources,
    plan.inputs.map(({ sourceIndex, page, quote }) => ({
      sourceIndex,
      page,
      quote,
    })),
  );
  assert.equal(quantityIssue(saved, '', text, sources, book), undefined);
  assert.ok(quantityIssue(response, '', text, sources, book));
  for (const patch of [
    { origin: 'original' },
    { stepId: 'missing' },
    { decimal: '-11900' },
    { unit: '元' },
    { sources: saved.quantities[0].sources.slice(1) },
  ])
    await assert.rejects(run(patch));
  await assert.rejects(run({}, claim + '[1]（PDF 第 8 页）。'));
  await assert.rejects(run({}, text, { ...book, basis: 'changed' }));
  await assert.rejects(run({}, text, { ...book, confirmation: null }));
});

test('a percentage-point spread carries both dependency chains but never a suggested answer', async () => {
  const docs = ['甲上年100万元，本年90万元', '乙上年100万元，本年110万元'].map(
    (s) => source(s),
  );
  const inputs = docs.flatMap((doc, i) =>
    ['100', i ? '110' : '90'].map((decimal, j) => ({
      ...plan.inputs[j],
      id: 'n' + i + j,
      sourceIndex: i + 1,
      page: 0,
      subject: i ? '乙' : '甲',
      literal: decimal + '万元',
      decimal,
      quote: doc.content,
    })),
  );
  const rates = docs.map((_, i) => ({
    ...plan.steps[0],
    id: 'r' + i,
    metric: '同比',
    operation: 'growthPct',
    left: 'n' + i + '1',
    right: 'n' + i + '0',
    unit: '%',
  }));
  const spread = {
    ...plan.steps[0],
    id: 'spread',
    metric: '甲减乙同比增速差',
    left: 'r0',
    right: 'r1',
    unit: '百分点',
    rationale: 'hidden provisional result',
  };
  const book = replayAnalysis(
    { ...plan, inputs, steps: [...rates, spread] },
    {
      ...confirmation,
      readings: inputs.map(({ id, decimal }) => ({ id, decimal, valid: true })),
    },
    docs,
    sections,
  );
  assert.equal(book.results.at(-1).display, '-20.00');
  const claim = '甲减乙同比增速差为-20.00个百分点';
  const check = (decimal) =>
    verifyQuantities(
      {
        modelId: 'gpt-4o',
        async generateObject({ messages }) {
          const instructions = messages[1].content.split('\n');
          const wire = JSON.parse(instructions[2]);
          assert.deepEqual(
            wire.steps[2].inputIds,
            inputs.map((i) => i.id),
          );
          assert.deepEqual(
            wire.steps.map((s) => [s.left, s.right]),
            [
              ['n01', 'n00'],
              ['n11', 'n10'],
              ['r0', 'r1'],
            ],
          );
          assert.doesNotMatch(
            JSON.stringify(wire),
            /20\.00|hidden provisional/,
          );
          return {
            checkedLines: [1],
            problems: [],
            quantities: [
              {
                line: 1,
                stepId: 'spread',
                origin: 'calculation',
                decimal,
                unit: '百分点',
                claim,
                sources: [],
              },
            ],
          };
        },
      },
      '对比两家公司同比',
      claim + '[1][2]。',
      docs,
      book,
    );
  assert.deepEqual(await check('-20'), []);
  await assert.rejects(check('20'), (e) => e.stage === 'report.quantities');
});
