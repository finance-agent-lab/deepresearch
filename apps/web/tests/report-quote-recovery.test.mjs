import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    if (
      s.startsWith('./') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
const { researchReport, validateCoverage } =
  await import('../src/lib/agents/search/reportResearch.ts');
hooks.deregister();

const plan = {
  topic: '业务变化',
  market: '行业 产量',
  industry: '产品 单价',
  filings: [],
  checks: [],
  sections: ['行业产量', '业务驱动'],
  forecastRequested: false,
};
const first = '同期行业出货量增幅为百分之二。';
const original = '储芯片产品量价齐升，存储业务持续向好；';
const proposed = original.replace('储', '儲');
const other = '本期收入 10 20';
const sources = [
  first,
  '[PDF 第 3 页]\n[OCR 待核]\n' +
    original +
    '\n[PDF 第 6 页]\n[OCR 待核]\n' +
    other,
].map((content, index) => ({
  content,
  metadata: { url: 'https://example.org/' + index, evidenceType: 'excerpt' },
}));
const coverage = [
  { sectionIndex: 1, sourceIndex: 1, quote: first, gap: '' },
  { sectionIndex: 2, sourceIndex: 2, quote: proposed, gap: '未披露产品单价。' },
];

async function audit(repair, rows = coverage) {
  const calls = [];
  const llm = {
    async generateObject({ schema, messages }) {
      if (schema.shape.sections) return plan;
      if (schema.shape.coverage) {
        calls.push('audit');
        return { coverage: rows, queries: [] };
      }
      calls.push('repair');
      assert.deepEqual(Object.keys(schema.shape), ['quote']);
      assert.deepEqual(JSON.parse(messages.at(-1).content), {
        section: plan.sections[1],
        proposed,
        passages: [original, other],
      });
      return repair();
    },
  };
  const { report } = await researchReport(
    { emitBlock() {} },
    {
      followUp: '研究产量与业务驱动',
      chatHistory: [],
      config: { llm, mode: 'balanced', sources: ['web'], fileIds: [] },
    },
    async () => ({ type: 'search_results', results: sources }),
  );
  assert.deepEqual(calls, ['audit', 'repair']);
  assert.equal(report.sectionEvidence[0].supporting[0].quote, first);
  return report;
}

test('one mistranscribed character gets one source-local retry and retains page and OCR flags', async () => {
  assert.match(
    validateCoverage({ coverage }, plan.sections, sources),
    /Section 2/,
  );
  const report = await audit(() => ({ quote: original }));
  assert.deepEqual(report.sectionEvidence[1].supporting, [
    { quote: original, sourceIndex: 2, page: 3, needsReview: true },
  ]);
  assert.deepEqual(report.limitations, ['业务驱动 — 未披露产品单价。']);
});

test('failed repairs leave a gap without borrowing another source, joining pages or merging numbers', async () => {
  for (const repair of [
    () => ({ quote: first, sourceIndex: 1 }),
    () => ({ quote: original + other }),
    () => ({ quote: '本期收入1020' }),
    () => ({ quote: proposed }),
    () => ({ quote: '' }),
    () => ({}),
    () => {
      throw new SyntaxError();
    },
  ]) {
    const report = await audit(repair);
    const row = report.sectionEvidence[1];
    assert.deepEqual(row.supporting, []);
    assert.match(row.gap, /未能.*核实/);
    assert.deepEqual(report.limitations, ['业务驱动 — ' + row.gap]);
    assert.doesNotMatch(JSON.stringify(report), /儲芯片|未披露产品单价/);
  }
});

test('structural defects, invalid references and entirely ungrounded reviews still fail closed', async () => {
  const [a, b] = coverage;
  for (const rows of [
    [a],
    [b, a],
    [a, { ...b, sourceIndex: 3 }],
    [a, { ...b, sourceIndex: 0, quote: '', gap: '' }],
    [{ ...a, sourceIndex: 0, quote: '', gap: '暂无依据' }, b],
    [{ ...a, quote: proposed }, b],
  ]) {
    await assert.rejects(
      audit(() => assert.fail('unexpected repair'), rows),
      /Invalid research plan/,
    );
  }
});

test('an interrupted repair is never recast as an evidence gap', async () => {
  const failure = new Error('provider disconnected');
  await assert.rejects(
    audit(() => {
      throw failure;
    }),
    failure,
  );
});

test('a failed quote in the seventh round clears the stale earlier passage only for its section', async () => {
  let rounds = 0;
  let repairs = 0;
  const llm = {
    async generateObject({ schema }) {
      if (schema.shape.sections)
        return {
          ...plan,
          filings: ['原始文件'],
          checks: ['抽样核对'],
          design: {
            question: '是否受价格影响？',
            scope: '本期',
            method: 'empirical',
            chapters: plan.sections.map((question) => ({
              question,
              comparison: '同期数据',
              alternative: '数量变化',
              evidence: '独立样本',
              query: plan.industry,
            })),
          },
        };
      if (schema.shape.quote) {
        repairs++;
        return { quote: proposed };
      }
      if (!schema.shape.queries) {
        assert.equal(rounds, 7);
        return { coverage };
      }
      return {
        // Each batch resolves a distinct primary observation. Otherwise the
        // research loop correctly stops before the seventh round.
        coverage: [
          rounds <= 2
            ? coverage[0]
            : {
                ...coverage[0],
                sourceIndex: rounds,
                quote: '同口径核验对照原始记录' + rounds,
              },
          { ...coverage[1], quote: original },
        ],
        queries: ['样本复核 ' + rounds],
      };
    },
  };
  const { report, searchFindings } = await researchReport(
    { emitBlock() {} },
    {
      followUp: '研究业务变化\n## 行业产量\n## 业务驱动',
      chatHistory: [],
      config: {
        llm,
        deepResearch: true,
        mode: 'quality',
        sources: ['web'],
        fileIds: [],
      },
    },
    async () => {
      rounds++;
      const source = sources[rounds - 1] ?? {
        content: '同口径核验对照原始记录' + rounds,
        metadata: {
          url: 'https://example.org/' + rounds,
          evidenceType: 'excerpt',
        },
      };
      return { type: 'search_results', results: [source] };
    },
  );
  assert.equal(repairs, 1);
  assert.equal(searchFindings.length, 7);
  assert.equal(report.sectionEvidence[0].supporting[0].quote, first);
  assert.deepEqual(report.sectionEvidence[1].supporting, []);
  assert.match(report.limitations[0], /业务驱动.*核实/);
});
