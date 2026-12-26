import {
  fixtureInput,
  requiredBody,
  fixtureBrief,
  intent,
  checked,
} from './research-fixtures.mjs';
const researchReport = (session, input, ...args) =>
  runresearchReport(session, fixtureInput(input), ...args);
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
const { researchReport: runresearchReport, validateCoverage } =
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
      assert.deepEqual(Object.keys(schema.shape), ['page', 'quote', 'gap']);
      const { record, ...request } = JSON.parse(messages[1].content);
      assert.equal(record.host, 'example.org');
      assert.deepEqual(request, {
        question: '研究产量与业务驱动',
        section: plan.sections[1],
        proposed,
        passages: [
          { page: 3, needsReview: true, text: original },
          { page: 6, needsReview: true, text: other },
        ],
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

test('a repeated chapter observation requires its own physical page, including after reordering', () => {
  const text = '[PDF 第 3 页]\n' + original + '\n[PDF 第 6 页]\n' + original;
  const file = { ...sources[1], content: text };
  const target = { ...coverage[1], sourceIndex: 1, quote: original, gap: '' };
  const records = [file, sources[0]];
  const check = (page) => validateCoverage({
    coverage: [{ ...coverage[0], sourceIndex: 2, page: 0 }, { ...target, page }],
  }, plan.sections, records);
  assert.equal(check(6), undefined);
  assert.equal(check(3), undefined);
  for (const page of [0, 4, undefined, null, -1, 3.1]) assert.match(check(page), /Section 2/);
});

test('one mistranscribed character gets one source-local retry and retains page and OCR flags', async () => {
  assert.match(
    validateCoverage({ coverage }, plan.sections, sources),
    /Section 2/,
  );
  const report = await audit(() => ({ page: 3, quote: original, gap: coverage[1].gap }));
  assert.deepEqual(report.sectionEvidence[1].supporting, [
    { quote: original, sourceIndex: 2, page: 3, needsReview: true },
  ]);
  assert.deepEqual(report.limitations, ['业务驱动 — 未披露产品单价。']);
});

test('failed repairs cannot invent a gap, borrow another source, join pages or merge numbers', async () => {
  for (const repair of [
    () => ({ page: 0, quote: first, sourceIndex: 1, gap: '' }),
    () => ({ page: 6, quote: original, gap: coverage[1].gap }),
    () => ({ page: 3, quote: original, gap: '' }),
    () => ({ page: 3, quote: original + other, gap: '' }),
    () => ({ page: 6, quote: '本期收入1020', gap: '' }),
    () => ({ page: 3, quote: proposed, gap: '' }),
    () => ({ page: 0, quote: '', gap: '' }),
    () => ({ page: 3, quote: '', gap: coverage[1].gap }),
    () => ({}),
    () => {
      throw new SyntaxError();
    },
  ]) {
    await assert.rejects(audit(repair), /Invalid research plan/);
  }
  const gap = '所给页段无法核实产品单位价格，无法分离价格影响。';
  const report = await audit(() => ({ page: 0, quote: '', gap }));
  assert.deepEqual(report.sectionEvidence[1].supporting, []);
  assert.deepEqual(report.limitations, ['业务驱动 — ' + gap]);
  assert.doesNotMatch(JSON.stringify(report), /儲芯片|未披露产品单价/);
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
        return { quote: '', gap: '所给记录无法核实产品单价，无法区分价格与数量。' };
      }
      // Vary evidence milestones, not just the wording of one quote.
      const done = !schema.shape.queries;
      const tests = [1, 2].map((sectionIndex) => ({
        sectionIndex,
        scope: '同批产品本期',
        priority: 'decisive',
        impact: '无法排除数量影响',
        status: sectionIndex === 1 && done ? 'verified' : 'partial',
        primary: sectionIndex === 1 && rounds >= 3,
        contrast:
          sectionIndex === 1 && rounds >= 4
            ? done
              ? { sourceIndex: 3, quote: '同口径核验对照原始记录3' }
              : { sourceIndex: 1, quote: first }
            : null,
        counter: sectionIndex === 1 && rounds >= 5 && !done,
        counterTo:
          sectionIndex === 1 && rounds >= 5 && !done
            ? '同期行业出货量没有增加。'
            : null,
        rival: done && sectionIndex === 1 ? 'weakened' : 'untested',
        next: done ? 'none' : 'comparison',
      }));
      if (done) {
        assert.equal(rounds, 7);
        return { coverage, tests };
      }
      return {
        tests,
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
      decision: requiredBody('行业产量', '业务驱动'),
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
