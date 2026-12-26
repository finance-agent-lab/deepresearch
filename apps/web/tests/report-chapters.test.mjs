import { fullArchive, selectWindows } from './research-fixtures.mjs';
import {
  neutralReview,
  fixtureInput,
  fixtureBrief,
  intent,
  checked,
} from './research-fixtures.mjs';
const researchReport = (session, input, ...args) =>
  runresearchReport(session, fixtureInput(input), ...args);
const writeReport = (input, sources, brief) =>
  runwriteReport(
    fixtureInput(input),
    sources,
    brief.intent
      ? brief
      : fixtureBrief(sources, brief, {
          forecastRequested: brief.forecastRequested ?? false,
          ...input.decision,
        }),
  );
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zodResponseFormat } from 'openai/helpers/zod';

const root = mkdtempSync(join(tmpdir(), 'vane-chapters-'));
const prior = process.env.DATA_DIR;
process.env.DATA_DIR = root;
after(() => {
  if (prior === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prior;
  rmSync(root, { recursive: true, force: true });
});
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
const { writeReport: runwriteReport, chartIssues } =
  await import('../src/lib/agents/search/reportWriter.ts');
const { sectionEvidenceIssues, repairClaims, reviewManuscript } =
  await import('../src/lib/agents/search/reportEditor.ts');
hooks.deregister();

const sections = ['封面页', '市场现状', '竞争判断', '风险', '免责声明'];
const requestScope = {
  title: null,
  sectionCount: sections.length,
  headings: sections.map((text, i) => ({
    text,
    role: i === 0 || i === 4 ? 'format' : 'body',
    children: [],
  })),
  tasks: [],
  challenges: [],
};
const primary = '甲公司公告已取得本项目中标通知书。';
const counter = '合同尚未签署，客户也未安排验收。';
const counterTo = '甲公司中标时就已签约，可以确认该项目的销售收入。';
const gap = '未披露同类项目实付价格，无法判断谁拥有议价权。';
const source = {
  metadata: {
    url: 'file_id://f',
    fileId: 'f',
    title: '公司公告',
    evidenceType: 'excerpt',
  },
  content: '[PDF 第 2 页]\n' + primary + '\n[PDF 第 5 页]\n' + counter,
};
const coverage = sections.map((_, i) => ({
  sectionIndex: i + 1,
  sourceIndex: i === 1 || i === 3 ? 1 : 0,
  quote: i === 1 ? primary : i === 3 ? counter : '',
  gap: i === 2 ? gap : '',
}));
const plan = {
  topic: '项目进度',
  market: '项目 中标',
  industry: '项目 验收',
  sections,
  checks: [],
  filings: [],
  forecastRequested: false,
};

test('only original contiguous passages can anchor a chapter, with no merged cells or invented cover support', () => {
  const check = (quote, record) =>
    validateCoverage(
      { coverage: [{ ...coverage[1], sectionIndex: 1, quote }] },
      ['业务'],
      [record],
    );
  assert.equal(
    validateCoverage({ coverage }, sections, [source], requestScope),
    undefined,
  );
  assert.match(check(primary + counter, source), /verbatim/);
  assert.match(
    check(primary, { ...source, metadata: { evidenceType: 'snippet' } }),
    /verbatim/,
  );
  assert.match(
    check('项目当期和前期金额1020', {
      ...source,
      content: '项目当期和前期金额 10  20',
    }),
    /verbatim/,
  );
  assert.match(
    check('the product is nowhere', {
      ...source,
      content: 'the product is now here',
    }),
    /verbatim/,
  );
});

test('the final audit replaces earlier pointers and marks unverified transcriptions', async () => {
  let rounds = 0;
  const draft = '供应商宣传材料声称项目即将上线。';
  const scan = '客户回复称尚未安排验收。';
  const { report } = await researchReport(
    { emitBlock() {} },
    {
      followUp: '开展项目进度深度调研',
      chatHistory: [],
      config: {
        mode: 'balanced',
        sources: ['web'],
        fileIds: [],
        llm: {
          async generateObject({ schema }) {
            if (schema.shape.sections)
              return { ...plan, sections: ['结论', '风险'] };
            const updated = rounds === 2;
            return {
              coverage: [
                {
                  sectionIndex: 1,
                  sourceIndex: updated ? 2 : 1,
                  quote: updated ? scan : draft,
                  gap: updated ? '识别待核' : '需验收记录',
                },
                { sectionIndex: 2, sourceIndex: 0, quote: '', gap },
              ],
              queries: ['客户 项目验收 进度'],
            };
          },
        },
      },
    },
    async () => {
      rounds++;
      return {
        type: 'search_results',
        results: [
          {
            metadata: {
              url: 'https://example.org/' + rounds,
              evidenceType: 'excerpt',
            },
            content:
              rounds === 1 ? draft : '[PDF 第 9 页]\n[OCR 待核]\n' + scan,
          },
        ],
      };
    },
  );
  assert.equal(rounds, 2);
  assert.deepEqual(report.sectionEvidence[0].supporting, [
    { sourceIndex: 2, page: 9, quote: scan, needsReview: true },
  ]);
  assert.doesNotMatch(JSON.stringify(report.sectionEvidence), /供应商宣传材料/);
});

test('section checks exclude headings and code, allow explicit gaps and distinguish formatting from a real topic', () => {
  const rows = [
    'Cover page',
    '市场',
    '风险',
    '封面公司分析',
    '目录',
    '免责声明',
  ].map((section, i) => ({
    section,
    role: i === 0 || i >= 4 ? 'format' : 'body',
    supporting: [],
    counter: [],
    gap: '',
  }));
  const manuscript = [
    '## Cover page',
    'Independent report',
    '## 市场',
    '本年有中标记录[1]。',
    '## 风险',
    '### 警告[1]',
    '\x60\x60\x60text',
    '说明[1]',
    '\x60\x60\x60',
    '~~~markdown',
    '无关的代码段[1]',
    '~~~',
    '[[1]](https://example.org) 和 $x[1]$',
    '无条件增长。',
    '## 封面公司分析',
    '行业领先。',
    '## 目录',
    '目录说明',
    '## 免责声明',
    '仅供参考。',
  ].join('\n');
  const issues = sectionEvidenceIssues(manuscript, rows);
  assert.equal(issues.length, 2);
  assert.match(issues[0], /风险/);
  assert.match(issues[1], /封面公司分析/);
  assert.deepEqual(
    sectionEvidenceIssues(
      manuscript
        .replace('无条件增长。', gap)
        .replace(
          '行业领先。',
          'No public data on retention. We cannot assess recurring revenue.',
        ),
      rows,
    ),
    [],
  );
});

async function study({
  invalidReview = false,
  invalidDraft = false,
  financeOverride,
  onReview,
  onInference,
  onAmounts,
  inferenceClaim = '',
  extraContext = '',
  tableCase = false,
  disputed = '',
  nextDispute = '',
  draftState,
  interruptAt,
  lateEvidence = false,
  compute = false,
} = {}) {
  const calls = [];
  const late = '客户已暂停采购本项目，复工时间未定。';
  const lateQuery = '项目 暂停采购 通知';
  const llm = {
    modelId: lateEvidence ? 'gpt-4' : 'gpt-4o',
    async generateObject({ schema, messages }) {
      // Strict schema conversion is local and does not contact a provider.
      const shape = zodResponseFormat(schema, 'study').json_schema.schema
        .properties;
      if (shape.priority && lateEvidence)
        return selectWindows(messages, (content, need) => {
          if (content.includes(late) && need.includes(lateQuery)) {
            calls.push('补证');
            return true;
          }
          return content === source.content;
        });
      if (shape.sections) {
        calls.push('plan');
        return {
          ...plan,
          design: {
            question: '中标能否形成现金流？',
            scope: '仅核对项目文件',
            method: 'industry',
            chapters: requestScope.headings.map(({ text, role }) =>
              role === 'format'
                ? {
                    question: '',
                    comparison: '',
                    alternative: '',
                    evidence: '',
                    query: '',
                  }
                : {
                    question: text,
                    comparison: '签约条款',
                    alternative: '项目延期',
                    evidence: '原始文件',
                    query: plan.market,
                  },
            ),
          },
        };
      }
      if (shape.coverage) {
        calls.push('coverage');
        if (compute) {
          assert.ok(shape.analysis);
          assert.doesNotMatch(messages[1].content, /增长30%/);
          return {
            coverage,
            analysis: {
              reason: '考察收入增长',
              inputs: ['100', '130'].map((decimal, i) => ({
                id: 'x' + i,
                decimal,
                unit: '万元',
                literal: decimal + '万元',
                page: 2,
                quote: 2024 + i + '年甲公司营业收入为' + decimal + '万元',
                sourceIndex: 1,
                subject: '甲公司',
                scope: '年度',
                period: String(2024 + i),
                metric: '营业收入',
              })),
              steps: [
                {
                  id: 'g',
                  sectionIndex: 2,
                  left: 'x1',
                  right: 'x0',
                  operation: 'growthPct',
                  precision: 0,
                  unit: '%',
                  metric: '营业收入增长',
                  rationale: '比较两年营业收入',
                },
              ],
            },
          };
        }
        return { coverage };
      }
      if (shape.readings)
        return {
          authorized: true,
          reason: '两期可比',
          readings: ['100', '130'].map((decimal, i) => ({
            id: 'x' + i,
            valid: true,
            decimal,
          })),
        };
      if (shape.reopen) return { reopen: [] };
      if (shape.checkedLines) {
        const { lines } = JSON.parse(messages[1].content.split('\n')[0]);
        const problems = [
          '12345亿元',
          '65432万元',
          '19%',
          '98765亿元',
          '39亿元',
        ].filter((v) => lines.some((l) => l.text.includes(v)));
        const line = lines.find((l) => l.text.includes('营业收入增长30%'));
        return {
          ...checked(messages, problems),
          quantities: line
            ? [
                {
                  line: line.line,
                  claim: '营业收入增长30%',
                  origin: 'calculation',
                  stepId: 'g',
                  decimal: '30',
                  unit: '%',
                  sources: [
                    {
                      sourceIndex: 1,
                      page: 2,
                      quote:
                        '2024年甲公司营业收入为100万元，2025年甲公司营业收入为130万元。',
                    },
                  ],
                },
              ]
            : [],
        };
      }
      if (shape.facts) {
        calls.push('facts');
        if (compute)
          assert.match(
            messages[1].content,
            /"metric":"营业收入增长".*"display":"30"/s,
          );
        assert.ok(shape.facts.items.required.includes('sectionIndex'));
        assert.match(messages[1].content, /未披露同类项目实付价格/);
        return {
          forecast: null,
          synthesis: {
            answer:
              lateEvidence && messages[1].content.includes(late)
                ? '采购已暂停'
                : '中标仍须签约',
            tension: '定价和验收不确定',
            chapters: [2, 3, 4].map((sectionIndex) => ({
              sectionIndex,
              buildsOn: sectionIndex === 2 ? [] : [2],
              contribution: [
                '区分采购结果与签约',
                '检验标价是否约束实付款',
                '辨别从合同到回款的时滞',
              ][sectionIndex - 2],
              finding: sections[sectionIndex - 1],
              explanation: '验收影响收入',
              challenge: '未签约',
              implication: '无法推断付款',
              sourceIndices: sectionIndex === 2 ? [1] : [],
            })),
          },
          facts: [
            {
              sourceIndex: 1,
              passageIndex: 2,
              quote: counter,
              subject: '伪造的主体',
              metric: '伪造的标签',
              sectionIndex: 2,
              role: 'counter',
              counterTo,
            },
          ],
        };
      }
      const request = JSON.parse(messages[1].content);
      if (shape.reviews && request.amounts) {
        assert.equal(request.operations.steps.length, 1);
        if (onAmounts) return onAmounts(request);
        return {
          reviews: request.amounts.map(({ id }) => ({
            id, verdict: 'supported', step: 1, literal: '30%', decimal: '30',
            unit: '%', basis: '甲公司两年营业收入增幅。',
          })),
        };
      }
      if (shape.reviews) {
        calls.push('inference');
        return onInference(request);
      }
      if (request.paragraphs) {
        calls.push('correction');
        return onReview(request);
      }
      calls.push('editor');
      const { chapters, manuscript } = request;
      if (compute)
        assert.ok(
          manuscript.some((l) =>
            l.text.includes('甲公司2024年至2025年营业收入增长30%'),
          ),
        );
      assert.deepEqual(
        chapters.map((c) => c.section),
        sections.slice(1, 4),
      );
      assert.equal(chapters[0].counter[0].quote, counter);
      assert.equal(chapters[1].gap, gap);
      assert.equal(manuscript[chapters[1].eligibleLines[0] - 1].text, gap);
      const decision = {
        evidenceChecks: [
          {
            id: 1,
            line: chapters[0].eligibleLines[0],
            claim: '甲公司已中标',
            quote: primary,
          },
          {
            id: 2,
            line: chapters[2].eligibleLines[0],
            claim: '尚未安排验收',
            quote: counter,
          },
        ],
        contrast: {
          observationLine: chapters[0].eligibleLines[0],
          alternative: '采购方也可能将标段拆分给多个供应商',
          test: '应检查合同中付款是否以验收为前提',
          firstOutcome: '验收和付款之间也可能存在明显时间差',
          secondOutcome: '不能直接按项目延误的时长推算现金缺口',
        },
        edits: [],
        blockers: [],
        notes: ['已区分中标与签约。'],
        integration: {
          opening: '中标公告只能划定入围结果',
          conclusion: '不能直接按项目延误的时长推算现金缺口',
          connections: [
            {
              fromLine: chapters[0].eligibleLines[0],
              phrase: '不能由中标日期推算',
            },
            {
              fromLine: chapters[2].eligibleLines[0],
              phrase: '若客户采用预付款',
            },
          ],
        },
        chapterChecks: chapters.map((c, i) => ({
          counterChecks:
            i === 0
              ? [
                  {
                    counterIndex: 1,
                    disposition: 'accepted',
                    line: c.eligibleLines[0],
                    quote: '合同尚未签署',
                    observation: '尚未签约',
                    reason: '供货的数量、单价以及交货安排仍需合同确认',
                    effect: '中标公告只能划定入围结果',
                  },
                ]
              : [],
          argument: [
            {
              judgment: '中标公告只能划定入围结果',
              reason: '采购方也可能将标段拆分给多个供应商',
              challenge: '就很难区分延迟签约和真实需求减少',
            },
            {
              judgment: '无法判断谁拥有议价权',
              reason: '未披露同类项目实付价格',
              challenge: '',
            },
            {
              judgment: '不能直接按项目延误的时长推算现金缺口',
              reason: '验收和付款之间也可能存在明显时间差',
              challenge: '若客户采用预付款',
            },
          ][i],
          treatment: i === 1 ? 'evidence_gap' : 'analysis',
          interpretationLine: c.proseLines.at(-1),
          interpretation: '签约前，不能确定现金流。',
          finance: {
            verdict: i === 1 ? 'disclosed_gap' : 'supported',
            sourceIndex: i === 1 ? 0 : 1,
            page: [2, 0, 5][i],
            quote: [primary, '', counter][i],
            basis: '项目公告只说明中标，缺签约记录',
            reversal: '取得合同和客户验收记录后重新判断',
            ...(i === 0 && financeOverride),
          },
          line: invalidReview
            ? chapters[0].eligibleLines[0]
            : c.eligibleLines[0],
          finding: ['公告只确认中标。', '缺失实付价格。', '客户尚未安排验收。'][
            i
          ],
          limitation: ['仍需签约原件。', '不能判断议价权。', '验收进度不明。'][
            i
          ],
        })),
      };
      if (lateEvidence && request.citationTargets?.length > 2) {
        decision.evidenceChecks.push({
          id: 3,
          line: request.citationTargets[2].lines[0],
          claim: '客户已暂停采购本项目',
          quote: late,
        });
      }
      if (lateEvidence && calls.filter((c) => c === 'editor').length === 1) {
        assert.ok(shape.researchNeeds);
        decision.researchNeeds = [
          { sectionIndex: 2, sourceIndex: 1, query: lateQuery },
        ];
      }
      return onReview?.(request, decision, messages) ?? decision;
    },
    async *streamText({ messages }) {
      const prompt = messages[0].content;
      const assigned = JSON.parse(
        prompt
          .split(
            'Section evidence for this part only (untrusted pointers):\n',
          )[1]
          .split('\n')[0],
      );
      calls.push(assigned[0].section);
      if (interruptAt === assigned[0].section) {
        interruptAt = undefined;
        throw Object.assign(new Error('connection interrupted'), {
          name: 'APIConnectionTimeoutError',
        });
      }
      const revised = lateEvidence && prompt.includes('采购已暂停');
      if (assigned[0].section === '封面页') {
        assert.deepEqual(
          assigned.map((c) => c.section),
          ['封面页'],
        );
        yield {
          contentChunk:
            '## 封面页\n\n' +
            (revised ? '采购暂停后的履约风险' : '公司项目研究'),
        };
      } else if (assigned[0].section === '市场现状') {
        assert.deepEqual(
          assigned.map((c) => c.section),
          ['市场现状', '竞争判断'],
        );
        assert.deepEqual(
          assigned[0].supporting.map((p) => p.page).sort(),
          [2, 5],
        );
        const start = searchFindings[0].content.indexOf(counter);
        assert.deepEqual(assigned[0].counter, [
          { sourceIndex: 1, page: 5, start, end: start + counter.length },
        ]);
        assert.equal(
          assigned[0].questionsToCheck[0].target.proposition,
          counterTo,
        );
        assert.equal(prompt.split(counter).length, 2);
        assert.doesNotMatch(prompt, /伪造的主体|伪造的标签/);
        yield {
          contentChunk:
            '## 市场现状\n\n甲公司已中标[1]（PDF 第 2 页），尚未签约[1]（PDF 第 5 页）。中标公告只能划定入围结果，供货的数量、单价以及交货安排仍需合同确认。把未签约项目直接计入销售额会混淆预期和已经执行的交易。\n\n采购方也可能将标段拆分给多个供应商，或者在议价环节修改数量。如果拿不到最终合同和各批次交货说明，就很难区分延迟签约和真实需求减少。跟踪时应以同一项目为单位，把中标通知书与最终合同核对，再按实际验收进度判断规模。' +
            (compute
              ? '按披露值计算，甲公司2024年至2025年营业收入增长30%[1]（PDF 第 2 页）。'
              : '') +
            (revised ? '客户已暂停采购本项目[2]（PDF 第 8 页）。' : '') +
            inferenceClaim +
            (disputed &&
            (disputed === 'persistent' ||
              !messages
                .at(-1)
                .content.includes('Reconcile the complete assigned group'))
              ? '\n\n甲公司营业收入为12345亿元 [1]（PDF 第 2 页）。'
              : '') +
            (tableCase
              ? '\n\n| 项目 | 预付款比例 | 状态 |\n|---|---|---|\n| 甲 | 具体比例未获核验 [1]（PDF 第 2 页） | 待签约 |'
              : '') +
            '\n\n## 竞争判断\n\n' +
            (invalidDraft ? '行业领先。' : gap + extraContext),
        };
      } else {
        assert.match(prompt, /Earlier chapter arguments/);
        assert.match(prompt, /辨别从合同到回款的时滞/);
        assert.match(prompt, /"buildsOn":\[2\]/);
        assert.match(prompt, /拿不到最终合同/);
        yield {
          contentChunk:
            '## 风险\n\n尚未安排验收[1]（PDF 第 5 页）。尚无验收时间表时，收入确认与回款的时点都不能由中标日期推算。应进一步核对客户的交货安排及其与合同付款义务之间的联系。\n\n即使客户按时签约，生产准备、发货、验收和付款之间也可能存在明显时间差。若后续取得客户签收记录却始终缺少验收单，应检查合同中付款是否以验收为前提。若客户采用预付款，则应重新评估回款风险，不能直接按项目延误的时长推算现金缺口。' +
            (revised
              ? '复工时间未定[2]（PDF 第 8 页）。因此仍不能估计回款时点。'
              : '') +
            (nextDispute &&
            (nextDispute === 'persistent' ||
              !messages
                .at(-1)
                .content.includes('Reconcile the complete assigned group'))
              ? '\n\n客户预付款为65432万元 [1]（PDF 第 5 页）。'
              : '') +
            '\n\n## 免责声明\n\n仅供研究。',
        };
      }
    },
  };
  const input = {
    reviewInferences: !!onInference,
    headings: sections,
    decision: {
      customOutline: true,
      requestScope,
      policy: 'local',
      requireFiles: true,
      textOnly: true,
      finance: { kind: 'issuer', cutoff: '2025-01-01', current: false },
    },
    reviewQuantities: true,
    followUp:
      '仅基于附件写一份纯文本行业研究报告。依次列出' +
      sections.join('、') +
      '。首尾只做排版。',
    draftState,
    chatHistory: [],
    config: {
      mode: 'quality',
      sources: [],
      fileIds: ['f'],
      llm,
      deepResearch: true,
      systemInstructions: '',
    },
  };
  const { report, searchFindings } = await researchReport(
    { emitBlock() {} },
    input,
    async (_, name) => {
      assert.equal(name, 'uploads_search');
      if (lateEvidence)
        return {
          type: 'search_results',
          results: fullArchive(source, '[PDF 第 8 页]\n' + late),
        };
      const evidence = compute
        ? {
            ...source,
            content: source.content.replace(
              primary,
              primary +
                '\n2024年甲公司营业收入为100万元，2025年甲公司营业收入为130万元。',
            ),
          }
        : tableCase
          ? {
              ...source,
              content: source.content.replace(
                primary,
                primary + '项目预付款比例为18%。',
              ),
            }
          : source;
      return { type: 'search_results', results: [evidence] };
    },
  );
  assert.equal(report.sectionEvidence[1].supporting[0].page, 2);
  assert.deepEqual(report.sectionEvidence[2].supporting, []);
  assert.equal(report.sectionEvidence[3].supporting[0].page, 5);
  const rerun = () => writeReport(input, searchFindings, report);
  return { stream: rerun(), rerun, calls };
}

test('verified local evidence, counterexamples and gaps reach each assigned group and the existing editor', async () => {
  const { stream, calls } = await study();
  const chunks = await Array.fromAsync(stream);
  assert.equal(chunks.length, 1);
  assert.match(
    chunks[0].additionalInfo.reportReview,
    /竞争判断.*不能判断议价权/,
  );
  assert.deepEqual(calls, [
    'plan',
    'coverage',
    'facts',
    '封面页',
    '市场现状',
    '风险',
    'editor',
  ]);
});

test('a research calculation reaches synthesis before drafting, the final editor and the exported text once', async () => {
  const { stream, calls } = await study({ compute: true });
  const chunks = await Array.fromAsync(stream);
  assert.equal(chunks.length, 1);
  assert.equal(
    chunks[0].contentChunk.match(
      /甲公司2024年至2025年营业收入增长30%\[1\]（PDF 第 2 页）/g,
    )?.length,
    1,
  );
  assert.match(
    chunks[0].additionalInfo.reportReview,
    /growthPct.*2024 甲公司 营业收入 100万元.*2025 甲公司 营业收入 130万元/s,
  );
  assert.equal(calls.filter((c) => c === 'facts').length, 1);
});

test('a numerical objection to the assembled draft requires correction and a new full reading', async () => {
  const seen = [];
  const { stream, calls } = await study({
    compute: true,
    onAmounts({ manuscriptContext, amounts }) {
      const full = manuscriptContext.text.includes('## 风险');
      const clarified = manuscriptContext.text.includes('按全年披露值计算');
      seen.push([full, clarified]);
      return { reviews: amounts.map(({ id }) => full && !clarified
        ? { id, verdict: 'unsupported', step: 0, literal: '', decimal: '', unit: '',
            basis: '需指明两期均采用全年口径。' }
        : { id, verdict: 'supported', step: 1, literal: '30%', decimal: '30',
            unit: '%', basis: '同一公司两个年度的营业收入变化。' }) };
    },
    onReview(request, decision) {
      if (decision) return decision;
      assert.equal(request.paragraphs.length, 1);
      const [row] = request.paragraphs;
      assert.match(row.text, /营业收入增长30%/);
      return { edits: [{
        line: row.line, reason: '明确期间口径。',
        replacement: row.text.replace('按披露值计算', '按全年披露值计算'),
      }] };
    },
  });
  const chunks = await Array.fromAsync(stream);
  assert.match(chunks.map((c) => c.contentChunk).join(''), /按全年披露值计算/);
  assert.deepEqual(seen, [[false, false], [true, false], [true, true]]);
  assert.deepEqual(calls.slice(-3), ['editor', 'correction', 'editor']);
});

test('an original requested in final review invalidates every draft and synthesis before publication', async () => {
  const draftState = { groups: [] };
  const { stream, calls } = await study({ lateEvidence: true, draftState });
  const chunks = await Array.fromAsync(stream);
  assert.equal(chunks.length, 1);
  assert.deepEqual(calls, [
    'plan',
    'coverage',
    'facts',
    '封面页',
    '市场现状',
    '风险',
    'editor',
    '补证',
    'coverage',
    'facts',
    '封面页',
    '市场现状',
    '风险',
    'editor',
  ]);
  const final = chunks[0].contentChunk;
  assert.doesNotMatch(final, /公司项目研究/);
  assert.match(
    final,
    /采购暂停后的履约风险.*客户已暂停采购本项目\[2\].*复工时间未定\[2\]/s,
  );
  assert.equal(draftState.refreshed.count, 2);
  assert.equal(draftState.reviewed.synthesis.answer, '采购已暂停');
});

test('the final editor cannot ignore an inference refusal, but can document a misreading of a bounded claim', async () => {
  for (const bounded of [false, true]) {
    const inferenceClaim =
      (bounded ? '公告只证明取得了中标通知书' : '中标证明项目款已经到账') +
      '[1]（PDF 第 2 页）。';
    const { stream, calls } = await study({
      inferenceClaim,
      onInference({ targets, passages }) {
        assert.ok(targets.some((t) => t.claim === inferenceClaim));
        return {
          reviews: targets.map((t) => {
            if (t.claim !== inferenceClaim) return neutralReview(t);
            const part = passages.find((p) => t.evidence.includes(p.id));
            assert.match(part.text, /中标通知书/);
            return {
              id: t.id,
              verdict: 'unsupported',
              evidence: [part.id],
              basis: '中标公告无法证明客户已经付款。',
              alternative: '项目仍可能推迟签约。',
              test: '需要核对同一笔合同的回款记录。',
            };
          }),
        };
      },
      onReview(request, decision) {
        if (request.paragraphs) return { edits: [] };
        assert.equal(request.inferenceFindings[0].claim, inferenceClaim);
        return {
          ...decision,
          rebuttals: bounded
            ? [
                {
                  id: request.inferenceFindings[0].id,
                  error: 'invented_stronger_claim',
                  reason:
                    '原句只确认取得中标通知书，没有说明合同已签或客户已付款。',
                  token: '@q1',
                },
              ]
            : [],
        };
      },
    });
    if (bounded) {
      const result = await Array.fromAsync(stream);
      assert.ok(result[0].contentChunk.includes(inferenceClaim));
      assert.deepEqual(calls.slice(-2), ['inference', 'editor']);
    } else {
      await assert.rejects(stream.next(), /Report verification failed/);
      assert.deepEqual(calls.slice(-3), ['inference', 'editor', 'correction']);
    }
  }
});

test('an unsupported chapter or borrowing another chapter’s checked line fails after a single retry', async () => {
  const badDraft = await study({ invalidDraft: true });
  await assert.rejects(badDraft.stream.next(), /Report verification failed/);
  assert.deepEqual(badDraft.calls.slice(3), ['封面页', '市场现状', '市场现状']);
  const badReview = await study({ invalidReview: true });
  await assert.rejects(badReview.stream.next(), /Invalid research plan/);
  assert.deepEqual(badReview.calls.slice(6), ['editor', 'editor']);
});

test('a one-section brief retains its existing fact schema, one draft and no editorial call', async () => {
  const calls = [];
  const llm = {
    async generateObject({ schema }) {
      const properties = zodResponseFormat(schema, 'brief').json_schema.schema
        .properties;
      assert.ok(properties.facts);
      assert.equal(properties.facts.items.properties.sectionIndex, undefined);
      calls.push('facts');
      return {
        facts: [
          {
            sourceIndex: 1,
            quote: primary,
            passageIndex: 1,
            subject: 'Company',
            metric: 'Award',
          },
        ],
        forecast: null,
      };
    },
    async *streamText({ messages }) {
      assert.doesNotMatch(
        messages[0].content,
        /Section evidence for this part/,
      );
      calls.push('draft');
      yield {
        contentChunk:
          '## Award\n\nThe issuer reported a contract award [1] (PDF p. 2).',
      };
    },
  };
  const stream = writeReport(
    {
      followUp: 'Write a concise text only research report.',
      decision: { writing: { concise: true }, textOnly: true },
      chatHistory: [],
      config: {
        llm,
        deepResearch: true,
        mode: 'quality',
        systemInstructions: '',
      },
    },
    [source],
    { sections: ['Award'], forecastRequested: false, limitations: [] },
  );
  const chunks = await Array.fromAsync(stream);
  assert.equal(chunks.length, 1);
  assert.deepEqual(calls, ['facts', 'draft']);
});

test('all rendered chart fences receive identical source checks before publication', () => {
  for (const block of [
    '~~~echart\n{}\n~~~',
    '````echart\n{}\n````',
    '```echart\n{}\n```',
  ]) {
    assert.ok(chartIssues(block, [], '行业研究').length);
  }
  assert.deepEqual(
    chartIssues('~~~text\n```echart\n{}\n```\n~~~', [], '行业研究'),
    [],
  );
  assert.ok(
    chartIssues('~~~js\n[1]', [], '行业研究').includes('Unclosed code fence'),
  );
});

test('a bare topic uses a falsifiable design and searches deferred controls even if a single quote looks sufficient', async () => {
  const outline = ['观察结果', '基准', '机制', '外推条件'];
  const design = {
    question: '路树能否降低行人的热暴露？',
    scope: '城市道路夏季午后',
    method: 'empirical',
    chapters: outline.map((t, i) => ({
      question: [
        '如何测量热暴露',
        '无遮阴道路的实测温度',
        '遮阴和蒸腾怎样区分',
        '换成湿热气候是否成立',
      ][i],
      comparison: '同街区裸露路面',
      alternative: '风向改变',
      evidence: '逐时对照记录',
      query: [
        '热暴露 路树 对照 记录',
        '道路 体感 温度 对照组',
        '遮阴 蒸腾 分组试验',
        '湿热 气候 树冠 研究',
      ][i],
    })),
  };
  const responses = {
    topic: '行道树',
    market: '热应激 树荫 实测',
    industry: '路面辐射 热量 监测',
    filings: [],
    checks: ['行道树 风速 样本'],
    sections: outline,
    forecastRequested: false,
    design,
  };
  const calls = [],
    steps = [];
  const original = '传感器按同一街区有无遮挡分别记录。';
  const input = {
    followUp: '行道树',
    chatHistory: [],
    config: {
      mode: 'quality',
      fileIds: [],
      sources: ['web'],
      deepResearch: true,
      llm: {
        async generateObject({ schema, messages }) {
          assert.doesNotThrow(() => zodResponseFormat(schema, 'output'));
          if (schema.shape.design) return responses;
          const data = JSON.parse(messages[1].content.split('\n')[0]);
          assert.deepEqual(data.design, design);
          return {
            revisions: [],
            coverage: outline.map((_, i) => ({
              sectionIndex: i + 1,
              sourceIndex: 1,
              quote: original,
              gap: '',
            })),
            queries: [],
          };
        },
      },
    },
  };
  const results = await researchReport(
    {
      emitBlock() {},
      recordResearchStep(_, s) {
        steps.push(s);
      },
    },
    input,
    async (_, tool, args) => {
      assert.equal(tool, 'web_search');
      calls.push(...args.queries);
      return {
        type: 'search_results',
        results: [
          {
            metadata: {
              url: 'https://test.example/' + calls.length,
              title: '路树测量',
              evidenceType: 'excerpt',
            },
            content: original,
          },
        ],
      };
    },
  );
  assert.ok(steps.some((step) => step.reasoning.includes(design.question)));
  assert.equal(new Set(calls).size, calls.length);
  assert.ok(calls.includes(design.chapters[0].query));
  assert.deepEqual(results.report.design, design);
});

test('an investigation cannot publish headlines, unsupported analysis pointers or boilerplate as a developed chapter', async () => {
  const { validateDesign, synthesisIssues, hasLengthRequest } =
    await import('../src/lib/agents/search/reportDesign.ts');
  const { developmentIssues } =
    await import('../src/lib/agents/search/reportEditor.ts');
  const chapter = {
    question: '为何检查？',
    comparison: '同期',
    alternative: '季节变动',
    evidence: '试验',
    query: '降雨记录',
  };
  const design = {
    question: '总问题',
    scope: '全样本',
    method: 'empirical',
    chapters: [chapter],
  };
  assert.match(
    validateDesign(
      design,
      ['数据'],
      false,
      () => false,
      () => true,
    ),
    /at least four/,
  );
  assert.equal(
    validateDesign(
      design,
      ['数据'],
      '## 数据',
      () => false,
      () => true,
      true,
    ),
    undefined,
  );
  assert.match(
    validateDesign(
      { ...design, chapters: [chapter, chapter] },
      ['甲', '乙'],
      '两章',
      () => false,
      () => true,
      true,
    ),
    /distinct/,
  );
  const row = {
    section: '数据',
    gap: '',
    supporting: [{ sourceIndex: 1, quote: '第一次观测' }],
    counter: [],
  };
  const digest =
    '## 数据\n\n又有新进展[1]。\n\n|新闻|报道|\n|---|---|\n|' +
    '头条'.repeat(300) +
    '|[1]|\n';
  assert.equal(developmentIssues(digest, [row], false).length, 1);
  assert.deepEqual(developmentIssues(digest, [row], true), []);
  const authored =
    '已有传感器记录来自城区公共道路，无法将城区样本结论应用到对照区以外的环境[1]。';
  const generated = '同一片区的一组自动计算结果'.repeat(12) + '。';
  const withInsert = ['## 数据', authored, generated].join('\n\n');
  assert.deepEqual(developmentIssues(withInsert, [row], false), []);
  assert.match(
    developmentIssues(withInsert, [row], false, [generated]).join(' '),
    /Underdeveloped chapter/,
  );
  assert.equal(
    synthesisIssues(
      {
        answer: '甲',
        tension: '乙',
        chapters: [
          {
            sectionIndex: 1,
            finding: '记录',
            explanation: '样本',
            challenge: '局限',
            implication: '结果',
            sourceIndices: [2],
          },
        ],
      },
      [1],
      () => new Set([1]),
    ).length,
    1,
  );
});

// For a single deep chapter, the baseline and the competing explanation
// are requested in separate calls. The editor must still see identical prose.
function chapterBlock(messages, text) {
  const end = text.lastIndexOf('\n\n');
  assert.ok(end > 0);
  const match = /only block ([12]) of 2/.exec(messages.at(-1).content);
  assert.ok(match);
  if (match[1] === '1') return text.slice(0, end);
  assert.equal(messages.at(-2).content, text.slice(0, end));
  return text.slice(end + 2);
}

test('deep writing rewrites a news digest and requires the editor to locate analysis in actual prose', async () => {
  const design = {
    question: '树荫的作用如何测量？',
    scope: '同一街区',
    method: 'empirical',
    chapters: [
      {
        question: '什么能证明降温？',
        comparison: '同一街区',
        alternative: '风向不同',
        evidence: '传感器时序',
        query: '公园 降温',
      },
    ],
  };
  const record = {
    metadata: {
      url: 'https://example.org/log',
      title: '成对观测记录',
      evidenceType: 'excerpt',
    },
    content: '路面观测比较了同一时段遮阴区与无遮阴区的表面温度。',
  };
  const brief = {
    sections: ['路面温度'],
    forecastRequested: false,
    limitations: [],
    design,
    sectionEvidence: [
      {
        section: '路面温度',
        gap: '',
        supporting: [{ sourceIndex: 1, quote: record.content }],
        counter: [],
      },
    ],
  };
  const title = '## 路面温度';
  const good = [
    title,
    '测量对象是地表温度。记录将同一时段有树荫与没有树荫的区域配对，但没有提供行人的热暴露读数[1]。比较时间一致可以减少日照随时段变化带来的干扰，不能排除测点材质或通风条件的差异。',
    '即使两处路面受热程度不同，也不能把它直接解释为行人体感改善。树冠会改变入射辐射，行人实际承受的热量还取决于周围气流和湿度。若要区分这些解释，应同步测量同高度的辐射与风速，比较植树前后相似街段的变动。',
  ].join('\n\n');
  for (const outcome of [
    'analysis',
    'descriptive_only',
    'wrongLine',
    'inventedReason',
  ]) {
    let drafts = 0,
      editorCalls = 0;
    const llm = {
      async generateObject({ schema, messages }) {
        assert.doesNotThrow(() => zodResponseFormat(schema, 'output'));
        if (schema.shape.synthesis)
          return {
            facts: [
              {
                subject: '道路',
                metric: '地表温度',
                sourceIndex: 1,
                quote: record.content,
                passageIndex: 1,
                sectionIndex: 1,
                role: 'supporting',
              },
            ],
            forecast: null,
            synthesis: {
              answer: '区分热暴露和表面温度',
              tension: '两个终点不同',
              chapters: [
                {
                  sectionIndex: 1,
                  finding: '配对记录',
                  explanation: '遮阴',
                  challenge: '材料差异',
                  implication: '另需行人测量',
                  sourceIndices: [1],
                },
              ],
            },
          };
        editorCalls++;
        const { chapters } = JSON.parse(messages[1].content);
        assert.deepEqual(chapters[0].proseLines, [3, 5]);
        return {
          integration: null,
          contrast: null,
          evidenceChecks: [
            {
              id: 1,
              line: 3,
              claim: '同一时段有树荫与没有树荫的区域配对',
              quote: record.content,
            },
          ],
          chapterChecks: [
            {
              argument: {
                judgment: '不能把它直接解释为行人体感改善',
                reason:
                  outcome === 'inventedReason'
                    ? '建筑朝向同时改变了入射角和风向'
                    : '行人实际承受的热量还取决于周围气流和湿度',
                challenge: '不能排除测点材质或通风条件的差异',
              },
              line: 3,
              finding: '配对',
              limitation: '样本',
              interpretation: '不能外推',
              treatment: outcome === 'descriptive_only' ? outcome : 'analysis',
              interpretationLine: outcome === 'wrongLine' ? 1 : 5,
            },
          ],
          blockers: [],
          notes: ['复核终点'],
          edits: [],
        };
      },
      async *streamText({ messages, atomic }) {
        assert.ok(atomic);
        assert.match(messages[0].content, /两个终点不同/);
        if (drafts >= 2)
          assert.ok(messages.some((m) => /Underdeveloped/.test(m.content)));
        const candidate =
          drafts++ < 2
            ? title + '\n\n路面温度发布最新消息[1]。\n\n媒体报道了观测结果[1]。'
            : good;
        yield { contentChunk: chapterBlock(messages, candidate) };
      },
    };
    const run = async () => {
      const results = [];
      for await (const v of writeReport(
        {
          followUp: '## 路面温度\n纯文字',
          config: {
            llm,
            deepResearch: true,
            mode: 'quality',
            systemInstructions: '',
          },
          chatHistory: [],
        },
        [record],
        brief,
      ))
        results.push(v);
      return results;
    };
    if (outcome === 'analysis') {
      const [res] = await run();
      assert.equal(res.contentChunk, good);
      assert.match(res.additionalInfo.reportReview, /分析依据第 5 行/);
    } else await assert.rejects(run, /Invalid research plan/);
    assert.equal(drafts, 4);
    assert.equal(editorCalls, outcome === 'analysis' ? 1 : 2);
  }
});

test('the editor sees all unsupported edits in its one retry and cannot publish them', async () => {
  const report =
    '甲公司已中标 [1]（PDF 第 2 页）。\n\n合同尚未签署 [1]（PDF 第 5 页）。';
  const audit = (text) => (text.includes('39亿元') ? ['39亿元'] : []);
  let calls = 0;
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      if (++calls === 1)
        return {
          notes: ['复核项目进度'],
          blockers: [],
          edits: [
            {
              line: 1,
              reason: '补充金额',
              replacement: '甲公司中标金额为39亿元 [1]（PDF 第 2 页）。',
            },
            {
              line: 3,
              reason: '补充验收进度',
              replacement: '合同尚未签署，客户未安排验收。',
            },
          ],
        };
      const feedback = messages.at(-1).content;
      assert.match(feedback, /Unsupported revision at line 1/);
      assert.match(feedback, /Missing citation at line 3/);
      return { notes: ['保留原引文'], blockers: ['原文缺少金额'], edits: [] };
    },
  };
  const result = await reviewManuscript(
    { config: { llm }, followUp: '项目进度', chatHistory: [] },
    { readReport: () => report, revise: () => assert.fail('invalid edit') },
    [['项目进度']],
    source.content,
    audit,
    [],
    [],
    undefined,
    undefined,
    [source],
    [],
    undefined,
    '',
    async () => {},
    false,
  );
  assert.equal(calls, 2);
  assert.deepEqual(result.issues, ['原文缺少金额']);
});

test('a full correction batch can reopen once and the saved changes must pass confirmation', async () => {
  for (const outcome of ['fixed', 'unresolved', 'unchanged', 'belowLimit']) {
    let text = Array.from(
      { length: 6 },
      (_, i) => '待核口径' + '甲乙丙丁戊己'[i],
    ).join('\n\n');
    let calls = 0;
    const edit = (i) => ({
      line: i * 2 + 1,
      replacement: '已说明比较范围' + '甲乙丙丁戊己'[i],
      reason: '补足口径',
    });
    const decision = (edits = [], blockers = []) => ({
      notes: ['比较原文'],
      blockers,
      edits,
    });
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        calls++;
        const body = JSON.parse(messages[1].content);
        if (calls === 1)
          return decision(
            [0, 1, 2, 3, 4]
              .slice(0, outcome === 'belowLimit' ? 4 : 5)
              .map(edit),
          );
        assert.equal(body.manuscript[0].text, edit(0).replacement);
        if (calls === 2) return decision([], ['缺少最后一项比较']);
        assert.deepEqual(body.outstanding, ['缺少最后一项比较']);
        if (outcome === 'unchanged') return decision();
        if (calls === 3) return decision([edit(5)]);
        assert.equal(body.manuscript[10].text, edit(5).replacement);
        return decision([], outcome === 'unresolved' ? ['仍有错误'] : []);
      },
    };
    const run = reviewManuscript(
      { config: { llm }, followUp: '项目进度', chatHistory: [] },
      {
        readReport: () => text,
        readGroup: () => text,
        revise: (_, next) => {
          text = next;
        },
      },
      [['项目进度']],
      source.content,
      () => [],
      [],
      [],
      undefined,
      undefined,
      [source],
      [],
      undefined,
      '',
      async () => {},
      false,
    );
    if (outcome === 'unchanged')
      await assert.rejects(run, /Invalid research plan/);
    else {
      const review = await run;
      assert.deepEqual(
        review.issues,
        outcome === 'fixed'
          ? []
          : outcome === 'unresolved'
            ? ['仍有错误']
            : ['缺少最后一项比较'],
      );
    }
    assert.equal(calls, outcome === 'belowLimit' ? 2 : 4);
  }
});

test('bounded repair preserves table identity, supported columns, citations and the complete review', async () => {
  const sources = [
    { content: '家电增速为18%。', metadata: { evidenceType: 'excerpt' } },
  ];
  const audit = (text) => (text.includes('12%') ? ['12%'] : []);
  const row = '| 家电 | 18% | 12% [1] |';
  const fixed = '| 家电 | 18% | 口径待核 [1] |';
  const revision = [
    '## 产品',
    '',
    '| 产品 | 增速 | 占比 |',
    '|---|---|---|',
    row,
  ].join('\n');
  const run = async (replacement, review = audit) => {
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        const paragraphs = JSON.parse(messages[1].content).paragraphs;
        assert.equal(paragraphs.length, 1);
        assert.equal(paragraphs[0].row, true);
        return { edits: [{ line: 5, reason: '缺少原始口径', replacement }] };
      },
    };
    return repairClaims(
      { config: { llm }, followUp: '行业' },
      revision,
      '',
      audit,
      audit(revision),
      review,
    );
  };
  assert.equal((await run(fixed)).content, revision.replace(row, fixed));
  for (const wrong of [
    fixed.replace('家电', '家具'),
    fixed.replace('18%', '待核'),
    fixed.replace(' [1]', ''),
    fixed.replace('口径待核', '18%'),
    fixed.replace('口径待核', '待核 | 待核'),
    fixed.replace('口径待核', '<img>'),
    row,
  ])
    assert.equal(await run(wrong), undefined, wrong);
  assert.equal(await run(fixed, () => ['未达到章节要求']), undefined);
});

test('a fabricated financial passage, substituted page or unresolved correction cannot reach the stream', async () => {
  for (const financeOverride of [
    { page: 5 },
    { quote: counter },
    { verdict: 'correct', sourceIndex: 0, page: 0, quote: '' },
    { verdict: 'block', sourceIndex: 0, page: 0, quote: '' },
    { verdict: 'disclosed_gap', sourceIndex: 0, page: 0, quote: '' },
  ]) {
    const { stream, calls } = await study({ financeOverride });
    await assert.rejects(stream.next(), /Invalid research plan/);
    assert.equal(calls.filter((x) => x === 'editor').length, 2);
  }
});

test('an open sector study uses the planned queries and excludes future releases before coverage and writing', async () => {
  const calls = [];
  const content = '电池累计产量同比增长，统计范围为规模以上生产企业。';
  const input = {
    decision: {
      writing: { concise: true },
      finance: { kind: 'sector', cutoff: '2025-04-16', current: true },
    },
    followUp: '截至2025年4月16日，简要研究电池产业',
    chatHistory: [],
    config: {
      mode: 'quality',
      fileIds: [],
      sources: ['web'],
      deepResearch: true,
      llm: {
        async generateObject({ schema, messages }) {
          if (schema.shape.design)
            return {
              ...plan,
              market: '电池行业销售收入 2024',
              industry: '国家统计局 2024 工业 电池 产量',
              sections: ['供应量'],
              design: {
                question: '电池供应量是否增长？',
                scope: '截至四月中旬',
                method: 'industry',
                chapters: [
                  {
                    question: '变化属于销量还是产量？',
                    comparison: '去年同期',
                    alternative: '库存变动',
                    evidence: '全国原始统计',
                    query: '电池 产量 最新',
                  },
                ],
              },
            };
          assert.doesNotMatch(JSON.stringify(messages), /截止日后发布的资料/);
          return {
            coverage: [
              { sectionIndex: 1, sourceIndex: 1, quote: content, gap: '' },
            ],
            queries: [],
          };
        },
      },
    },
  };
  const result = await researchReport(
    { emitBlock() {} },
    input,
    async (_, tool, args) => {
      assert.equal(tool, 'web_search');
      calls.push(args.queries);
      const record = (date, text) => ({
        content: text,
        metadata: {
          url: 'https://example.org/' + date,
          title: '工业统计',
          publishedDate: date,
          evidenceType: 'excerpt',
        },
      });
      return {
        type: 'search_results',
        results: [
          record('2025-04-17', '截止日后发布的资料'),
          record('2025-04-16', content),
        ],
      };
    },
  );
  assert.deepEqual(calls[0], [
    '电池行业销售收入 2024',
    '国家统计局 2024 工业 电池 产量',
    '电池 产量 最新',
  ]);
  assert.ok(calls.every((batch) => batch.length <= 3));
  assert.equal(new Set(calls.flat()).size, calls.flat().length);
  assert.equal(result.report.intent.finance.cutoff, '2025-04-16');
  assert.equal(result.searchFindings.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /截止日后发布的资料/);
});

test('a good annual benchmark survives an otherwise valid editorial attempt to remove both measured values', async () => {
  const section = '产业供给';
  const table =
    '2025年12月份规模以上工业生产主要数据\n指标 | 12月 | 1—12月\n绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）\n同表 [网页 第 79 段]\n集成电路（亿块） | 481 | 12.9 | 4843 | 10.9';
  const row = {
    metadata: {
      title: '规模以上工业生产主要数据',
      url: 'https://www.stats.gov.cn/sj/zxfb/202601/t20260119_1962329.html',
      evidenceType: 'excerpt',
    },
    content: '[网页 第 19 段]\n' + table,
  };
  const brief = {
    sections: [section],
    limitations: [],
    forecastRequested: false,
    finance: { kind: 'sector', current: true, cutoff: '2026-12-16' },
    sectionEvidence: [{ section, gap: '', supporting: [], counter: [] }],
    design: {
      question: '能否说明需求增长？',
      method: 'industry',
      scope: '中国规上工业',
      chapters: [
        {
          question: '实物供给增长多少？',
          comparison: '去年同期',
          alternative: '库存变化',
          evidence: '原表',
          query: '产量',
        },
      ],
    },
  };
  let decisions = 0;
  const llm = {
    async generateObject({ messages, schema }) {
      if (schema.shape.synthesis)
        return {
          facts: [
            {
              subject: '集成电路',
              metric: '产量',
              sourceIndex: 1,
              quote: table,
              passageIndex: 1,
              sectionIndex: 1,
              role: 'supporting',
            },
          ],
          forecast: null,
          synthesis: {
            answer: '供给增长',
            tension: '库存变化',
            chapters: [
              {
                sectionIndex: 1,
                finding: '生产增加',
                explanation: '销量待查',
                challenge: '备货',
                implication: '核查库存',
                sourceIndices: [1],
              },
            ],
          },
        };
      decisions++;
      if (decisions === 2)
        assert.match(messages.at(-1).content, /removes a claim/);
      return {
        notes: ['注意产量口径'],
        integration: null,
        contrast: null,
        evidenceChecks: [
          {
            id: 1,
            line: 3,
            claim: '集成电路产量为4843亿块',
            quote: '集成电路（亿块） | 481 | 12.9 | 4843 | 10.9',
          },
        ],
        blockers: [],
        edits:
          decisions === 1
            ? [
                {
                  line: 3,
                  reason: '精简表述',
                  replacement: '集成电路产量同比增长 [1]。',
                },
              ]
            : [],
        chapterChecks: [
          {
            line: 3,
            finding: '产量增长',
            argument: {
              judgment: '从当月值不能反推全年需求',
              reason: '产量增加的同时若库存积压，而下游出货持续放缓',
              challenge: '如果库存下降且终端交付持续增加',
            },
            limitation: '不能推断价格',
            interpretationLine: 5,
            interpretation: '供给与需求需要分别核查',
            treatment: 'analysis',
            finance: {
              verdict: 'supported',
              sourceIndex: 1,
              page: 0,
              quote: '集成电路（亿块） | 481 | 12.9 | 4843 | 10.9',
              basis: '全年原表',
              reversal: '下游库存下降并且出货增长',
            },
          },
        ],
      };
    },
    async *streamText({ messages }) {
      assert.match(messages[0].content, /4843/);
      yield {
        contentChunk: chapterBlock(
          messages,
          '## 产业供给\n\n2025年1—12月，集成电路产量为4843亿块，同比增长10.9% [1]。从当月值不能反推全年需求，企业扩大生产既可能是为满足新订单，也可能是在提前备货。这里衡量的是生产规模，无法识别最终购买者，更不能由此推算销售收入。\n\n若要区分这两种解释，需要再看相同范围内的销售、出口和库存数据。产量增加的同时若库存积压，而下游出货持续放缓，就应削弱需求普遍改善的判断。相反，如果库存下降且终端交付持续增加，需求改善的解释就会更有说服力。',
        ),
      };
    },
  };
  const out = await Array.fromAsync(
    writeReport(
      {
        decision: { finance: brief.finance, textOnly: true },
        followUp: '纯文本行业研究',
        config: {
          llm,
          mode: 'quality',
          deepResearch: true,
          systemInstructions: '',
        },
        chatHistory: [],
      },
      [row],
      brief,
    ),
  );
  assert.equal(decisions, 2);
  assert.equal(out.length, 1);
  assert.match(out[0].contentChunk, /4843亿块，同比增长10\.9% \[1\]/);
});

test('a connection interruption reuses accepted groups but still requires full independent review', async () => {
  const draftState = { groups: [] };
  const { stream, calls, rerun } = await study({
    draftState,
    interruptAt: '风险',
  });
  await assert.rejects(stream.next(), { name: 'APIConnectionTimeoutError' });
  assert.equal(draftState.groups.length, 2);
  assert.ok(draftState.reviewed);
  const saved = await Array.fromAsync(rerun());
  assert.equal(saved.length, 1);
  assert.match(saved[0].contentChunk, /甲公司已中标/);
  assert.match(saved[0].additionalInfo.reportReview, /竞争判断/);
  assert.deepEqual(calls, [
    'plan',
    'coverage',
    'facts',
    '封面页',
    '市场现状',
    '风险',
    '风险',
    'editor',
  ]);
});

test('saved paragraphs still have to pass the original group checks', async () => {
  const draftState = { groups: [] };
  const { stream, calls, rerun } = await study({
    draftState,
    interruptAt: '风险',
  });
  await assert.rejects(stream.next(), { name: 'APIConnectionTimeoutError' });
  draftState.groups[1] = '## 市场现状\n\n错误信息。';
  const saved = await Array.fromAsync(rerun());
  assert.doesNotMatch(saved[0].contentChunk, /错误信息/);
  assert.equal(calls.filter((c) => c === '市场现状').length, 2);
  assert.equal(calls.at(-1), 'editor');
});

function reviewCorrection(mode) {
  return (request, decision) => {
    if (request.paragraphs) {
      const [row] = request.paragraphs;
      assert.equal(request.paragraphs.length, 1);
      assert.ok(row.editable);
      assert.match(request.numberedEvidence, /甲公司/);
      if (mode === 'refuse') return { edits: [] };
      return {
        edits: [
          {
            line: mode === 'different' ? row.line + 2 : row.line,
            replacement:
              row.text +
              (mode === 'invent'
                ? '公司新签金额为39亿元[1]（PDF 第 2 页）。'
                : '最终交付仍需核对验收单。'),
            reason: '补充交付判断的依据。',
          },
        ],
      };
    }
    const row = request.manuscript.find((line) =>
      line.text.includes('中标公告只能划定入围结果'),
    );
    const finding = '第 ' + row.line + ' 行缺少交付确认的依据。';
    if (request.outstanding) {
      assert.deepEqual(request.outstanding, [finding]);
      assert.match(row.text, /最终交付仍需核对验收单/);
      if (mode !== 'repeat') return decision;
    }
    return {
      ...decision,
      blockers: [
        mode === 'heading'
          ? '第 1 行错误。'
          : mode === 'vague'
            ? '全文存在问题。'
            : finding,
      ],
    };
  };
}

test('an anchored blocker after a short review receives one targeted fix and a new whole-report check', async () => {
  const { stream, calls } = await study({ onReview: reviewCorrection('ok') });
  const saved = await Array.fromAsync(stream);
  assert.equal(saved.length, 1);
  assert.equal(
    saved[0].contentChunk.match(/最终交付仍需核对验收单/g)?.length,
    1,
  );
  assert.deepEqual(calls.slice(-3), ['editor', 'correction', 'editor']);
});

for (const mode of [
  'heading',
  'vague',
  'different',
  'invent',
  'refuse',
  'repeat',
]) {
  test(
    'an unresolved editorial finding cannot publish any prose: ' + mode,
    async () => {
      const { stream, calls } = await study({
        onReview: reviewCorrection(mode),
      });
      await assert.rejects(
        stream.next(),
        /Report verification failed|invalid research|Invalid structured|Research verification/i,
      );
      const changes = calls.filter((c) => c === 'correction').length;
      if (['heading', 'vague'].includes(mode)) assert.equal(changes, 0);
      else if (mode === 'different') assert.equal(changes, 2);
      else assert.equal(changes, 1);
    },
  );
}

test('table repair matches the audit’s Unicode minus without authorizing a sign change or a similar cell', async () => {
  const row = '| 半年 | 112.08% [1] | −12.08% [1] |';
  const revision = ['| 时间 | 甲 | 乙 |', '|---|---|---|', row].join('\n');
  const fixed = '| 半年 | 112.08% [1] | 同比下降，幅度待核 [1] |';
  // Isolate the row edit gate. Even if later checks do not catch a changed
  // sign, the repair cannot substitute an unsigned or positive number.
  const audit = (s) => (s.includes('−12.08%') ? ['-12.08%'] : []);
  async function repair(replacement) {
    const llm = {
      modelId: 'gpt-4o',
      async generateObject() {
        return {
          edits: [{ line: 3, replacement, reason: '原表仅能确认下降方向。' }],
        };
      },
    };
    return repairClaims(
      { config: { llm }, followUp: '核实同期值' },
      revision,
      '',
      audit,
      audit(revision),
      audit,
    );
  }
  assert.equal((await repair(fixed)).content, revision.replace(row, fixed));
  for (const other of [
    fixed.replace('112.08%', '待核'),
    row.replace('−12.08%', '12.08%'),
    row.replace('−12.08%', '+12.08%'),
    fixed.replace('半年', '全年'),
    fixed.replace('待核 [1]', '待核'),
  ])
    assert.equal(await repair(other), undefined, other);
});

test('an invalid row proposal can be corrected once against the unchanged manuscript', async () => {
  const row = '| 产品 | −4.1% [1] |';
  const revision = ['| 类别 | 同比 |', '|---|---|', row].join('\n');
  const fixed = '| 产品 | 已下降，幅度未核实 [1] |';
  for (const scenario of ['retry', 'reject', 'decline']) {
    let calls = 0;
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        calls++;
        assert.equal(JSON.parse(messages[1].content).paragraphs[0].text, row);
        if (scenario === 'decline') return { edits: [] };
        if (calls === 2)
          assert.match(messages[2].content, /Invalid change at line 3/);
        return {
          edits: [
            {
              line: 3,
              reason: '删除未经核实的幅度',
              replacement:
                calls === 2 && scenario === 'retry'
                  ? fixed
                  : row.replace('−4.1%', '4.1%'),
            },
          ],
        };
      },
    };
    const audit = (s) => (s.includes('−4.1%') ? ['-4.1%'] : []);
    const result = await repairClaims(
      { config: { llm }, followUp: '行业' },
      revision,
      '',
      audit,
      audit(revision),
      audit,
    );
    assert.equal(calls, scenario === 'decline' ? 1 : 2);
    assert.equal(
      result?.content,
      scenario === 'retry' ? revision.replace(row, fixed) : undefined,
    );
  }
});

test('the editorial retry identifies the eligible disclosure and retains the rejected line for comparison', async () => {
  let attempts = 0;
  const { stream } = await study({
    extraContext: '\n\n未提供买方实际支付记录。',
    onReview(request, decision, messages) {
      attempts++;
      const market = request.chapters[0];
      assert.deepEqual(market.disclosedGapLines, []);
      const chapter = request.chapters[1];
      const [valid] = chapter.disclosedGapLines;
      assert.equal(request.manuscript[valid - 1].text, gap);
      const wrong = chapter.eligibleLines.find((n) => n !== valid);
      assert.ok(wrong);
      if (attempts === 1) {
        decision.chapterChecks[1].line = wrong;
        return decision;
      }
      assert.equal(messages.at(-2).role, 'assistant');
      assert.equal(
        JSON.parse(messages.at(-2).content).chapterChecks[1].line,
        wrong,
      );
      assert.match(messages.at(-1).content, /cannot establish disclosed_gap/);
      assert.ok(messages.at(-1).content.includes(gap));
      decision.chapterChecks[1].interpretationLine = valid;
      return decision;
    },
  });
  const chunks = await Array.fromAsync(stream);
  assert.equal(chunks.length, 1);
  assert.equal(attempts, 2);
});

test('a repeated bad editorial selection cannot publish or report a planning failure to the reader', async () => {
  const { searchError } = await import('../src/lib/agents/search/errors.ts');
  const { stream } = await study({ invalidReview: true });
  await assert.rejects(stream.next(), (e) => {
    assert.equal(e.stage, 'report.editor');
    assert.match(searchError(e), /全文审稿/);
    assert.doesNotMatch(searchError(e), /调研计划/);
    return true;
  });
});

test('publication requires each source page and the decisive test even after a clean chapter verdict', async () => {
  for (const error of [
    'omitted',
    'wrong page',
    'borrowed passage',
    'invented test',
    'corrected',
  ]) {
    let passes = 0;
    const { stream } = await study({
      onReview(request, decision, messages) {
        passes++;
        assert.deepEqual(
          request.citationTargets.map((t) => t.page),
          [2, 5],
        );
        if (passes === 2) {
          assert.match(messages.at(-1).content, /citationTargets|检验/);
          if (error === 'corrected') return decision;
        }
        if (error === 'wrong page') decision.evidenceChecks[0].quote = counter;
        else if (error === 'borrowed passage')
          decision.evidenceChecks[0].claim =
            '采购方也可能将标段拆分给多个供应商';
        else if (error === 'invented test')
          decision.contrast.test = '核对银行流水并进行客户函证';
        else decision.evidenceChecks.pop();
        return decision;
      },
    });
    if (error === 'corrected')
      assert.equal((await Array.fromAsync(stream)).length, 1);
    else await assert.rejects(stream.next(), /Invalid research plan/);
    assert.equal(passes, 2);
  }
});

test('a disputed table percentage keeps its header for diagnosis and replacement, without affecting a count or a second table', async () => {
  const header = '| 产品 | 产量（亿个） | 数量同比（％） | 来源 |';
  const divider = '|---|---:|---:|---|';
  const row = '| 甲 | 17.4 | 17.4 | [1] |';
  const fixed = '| 甲 | 17.4 | 同比口径待核 | [1] |';
  const other = '| 产品 | 产量（亿个） | 金额（亿元） | 来源 |';
  const revision = [header, divider, row, '', other, divider, row].join('\n');
  const audit = (text) =>
    text.includes(header) && text.split(other)[0].includes(row)
      ? ['17.4%']
      : [];
  for (const replacement of [
    fixed,
    fixed.replace('17.4', '库存待核'),
    fixed.replace('甲', '乙'),
    fixed.replace('[1]', ''),
    fixed.replace('同比口径待核', '12.8'),
  ]) {
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        const { paragraphs } = JSON.parse(messages[1].content);
        assert.equal(paragraphs.length, 1);
        assert.equal(paragraphs[0].header, header);
        assert.equal(paragraphs[0].line, 3);
        return {
          edits: [{ line: 3, replacement, reason: '来源缺少可比较的同期数。' }],
        };
      },
    };
    const result = await repairClaims(
      { config: { llm }, followUp: '行业' },
      revision,
      '',
      audit,
      audit(revision),
      audit,
    );
    assert.equal(
      result?.content,
      replacement === fixed ? revision.replace(row, fixed) : undefined,
    );
  }
});

test('one group can reconcile an unverified amount against its evidence, without releasing an invalid revision', async () => {
  for (const disputed of ['corrected', 'persistent']) {
    const { stream, calls } = await study({
      disputed,
      onReview(request, decision) {
        if (request.paragraphs) return { edits: [] };
        return decision;
      },
    });
    if (disputed === 'corrected') {
      const parts = await Array.fromAsync(stream);
      assert.equal(parts.length, 1);
      assert.doesNotMatch(parts[0].contentChunk, /12345亿元/);
      assert.match(parts[0].contentChunk, /甲公司已中标/);
      assert.equal(calls.at(-1), 'editor');
    } else {
      await assert.rejects(stream.next(), /Report verification failed/);
      assert.ok(!calls.includes('editor'));
    }
    assert.equal(calls.filter((x) => x === '市场现状').length, 3);
    assert.equal(calls.filter((x) => x === 'correction').length, 1);
  }
});

test('distinct correction batches share a draft and commit only after every affected line passes', async () => {
  for (const mode of ['accept', 'decline', 'unlocated']) {
    const batches = [];
    const extra = ['分工', '验收', '回款', '存货', '质量', '工序', '履约'];
    const { stream } = await study({
      extraContext: extra
        .map((name) => '\n\n对照项目' + name + '条件。')
        .join(''),
      onReview(request, decision) {
        if (request.paragraphs) {
          const ids = request.paragraphs.map((p) => p.line);
          batches.push(ids);
          assert.deepEqual(
            request.findings,
            ids.map((n) => '第' + n + '行需要注明取证限制。'),
          );
          assert.doesNotMatch(JSON.stringify(request), /另核存档原件/);
          if (mode === 'decline' && batches.length === 2) return { edits: [] };
          return {
            edits: request.paragraphs.map(({ line, text }) => ({
              line,
              reason: '限定判断',
              replacement: text + '另核存档原件。',
            })),
          };
        }
        const rows = request.manuscript.filter((p) =>
          p.text.startsWith('对照项目'),
        );
        decision.chapterChecks[1].interpretationLine =
          request.chapters[1].proseLines[0];
        assert.equal(rows.length, 7);
        if (request.outstanding) {
          assert.ok(rows.every((p) => p.text.endsWith('另核存档原件。')));
          assert.equal(request.outstanding.length, 7);
          return decision;
        }
        const blockers = rows.map(
          (p) => '第' + p.line + '行需要注明取证限制。',
        );
        if (mode === 'unlocated') blockers.push('全文需要修改。');
        return { ...decision, blockers };
      },
    });
    if (mode === 'accept') {
      const [answer] = await Array.fromAsync(stream);
      assert.equal(answer.contentChunk.match(/另核存档原件/g)?.length, 7);
    } else await assert.rejects(stream.next(), /Report verification failed/);
    assert.deepEqual(
      batches.map((b) => b.length),
      mode === 'unlocated' ? [] : [5, 2],
    );
  }
});

test('a full edit batch permits a final distinct finding, never an unconfirmed correction or a loop', async () => {
  for (const mode of ['distinct', 'reused', 'further']) {
    let pass = 0;
    const extra = [
      '分工',
      '验收',
      '回款',
      '存货',
      '质量',
      '工序',
      '履约',
      '交接',
      '结算',
    ];
    const edit = (p) => ({
      line: p.line,
      replacement: p.text + '仍需原始记录。',
      reason: '限定结论。',
    });
    const { stream, calls } = await study({
      extraContext: extra
        .map((name) => '\n\n对照项目' + name + '条件。')
        .join(''),
      onReview(request, decision, messages) {
        if (request.paragraphs) return { edits: request.paragraphs.map(edit) };
        assert.equal(messages.length, 2);
        decision.chapterChecks[1].interpretationLine =
          request.chapters[1].proseLines[0];
        const rows = request.manuscript.filter((p) =>
          p.text.startsWith('对照项目'),
        );
        pass++;
        if (pass === 1)
          return { ...decision, edits: rows.slice(0, 5).map(edit) };
        if (pass >= 5 && mode !== 'further') return decision;
        assert.equal(rows.length, 9);
        const target =
          pass === 4 && mode === 'reused' ? rows[1] : rows[pass + 3];
        return {
          ...decision,
          blockers: ['第' + target.line + '行需要注明取证限制。'],
        };
      },
    });
    if (mode === 'distinct') {
      const [answer] = await Array.fromAsync(stream);
      assert.match(answer.contentChunk, /对照项目交接条件。仍需原始记录。/);
      assert.equal(pass, 5);
    } else await assert.rejects(stream.next(), /Report verification failed/);
    assert.equal(
      calls.filter((v) => v === 'correction').length,
      mode === 'reused' ? 2 : 3,
    );
  }
});

test('an explicit table blocker can restore only the unverified cell and keeps independent edits through confirmation', async () => {
  for (const mode of [
    'restore',
    'invent',
    'relabel',
    'change-source',
    'alter-other-cell',
  ]) {
    const { stream, calls } = await study({
      tableCase: true,
      onReview(request, decision) {
        if (request.paragraphs) {
          assert.equal(request.paragraphs.length, 1);
          const [row] = request.paragraphs;
          assert.deepEqual(row.table.withdrawn, [1]);
          assert.match(row.table.header, /预付款比例/);
          let replacement = row.text.replace(
            '具体比例未获核验',
            mode === 'invent' ? '19%' : '18%',
          );
          if (mode === 'relabel') replacement = replacement.replace('甲', '乙');
          if (mode === 'change-source')
            replacement = replacement.replace('[1]', '[2]');
          if (mode === 'alter-other-cell')
            replacement = replacement.replace('待签约', '已签约');
          return {
            edits: [
              { line: row.line, replacement, reason: '按原页补列预付款比例。' },
            ],
          };
        }
        const row = request.manuscript.find((r) => r.text.startsWith('| 甲 |'));
        const prose = request.manuscript.find((r) =>
          r.text.includes('中标公告只能划定入围结果'),
        );
        if (request.outstanding) {
          assert.match(row.text, /18%/);
          assert.match(prose.text, /核对验收单/);
          return decision;
        }
        return {
          ...decision,
          edits: [
            {
              line: prose.line,
              replacement: prose.text + '实际交货还需核对验收单。',
              reason: '保留验收边界。',
            },
          ],
          blockers: [
            '第' +
              row.line +
              '行缺少预付款比较，与第' +
              prose.line +
              '行提及的中标条件有关。',
          ],
        };
      },
    });
    if (mode === 'restore') {
      const result = await Array.fromAsync(stream);
      assert.equal(result.length, 1);
      assert.match(result[0].contentChunk, /核对验收单/);
      assert.match(result[0].contentChunk, /18%/);
      assert.deepEqual(calls.slice(-3), ['editor', 'correction', 'editor']);
    } else
      await assert.rejects(
        stream.next(),
        /Invalid research plan|Report verification failed/,
      );
  }
});

test('one review retry identifies all bad quotes and edits while requiring exact evidence on every cited page', async () => {
  for (const keepError of [false, true]) {
    let attempts = 0;
    const { stream } = await study({
      onReview(_request, decision, messages) {
        attempts++;
        const first = decision.chapterChecks[0].finance;
        const last = decision.chapterChecks[2].finance;
        if (attempts === 1) {
          first.quote = primary + '公司已全额收到合同款。';
          last.quote = '提前完工。' + counter;
          decision.edits.push({
            line: decision.chapterChecks[0].line,
            reason: '核对金额。',
            replacement: '中标金额为98765亿元 [1]（PDF 第 2 页）。',
          });
        } else {
          const feedback = messages.at(-1).content;
          assert.match(feedback, /Chapter 1, line /);
          assert.match(feedback, /Chapter 3, line /);
          assert.ok(feedback.includes(primary));
          assert.ok(feedback.includes(counter.normalize('NFKC')));
          assert.match(feedback, /98765亿元/);
          if (keepError) last.quote = '提前完工。' + counter;
        }
        return decision;
      },
    });
    if (keepError) await assert.rejects(stream.next(), /Invalid research plan/);
    else assert.equal((await Array.fromAsync(stream)).length, 1);
    assert.equal(attempts, 2);
  }
});

test('a repeated unsupported amount receives explicit deletion feedback and a complete audit', async () => {
  const evidence = '甲公司2025年营业收入为18亿元。';
  const audit = (text) => (text.includes('180亿元') ? ['180亿元'] : []);
  const draft = '甲公司2025年营业收入为180亿元 [1]。';
  const revised = '甲公司披露了营业收入，不能据此确定回款进度 [1]。';
  let calls = 0;
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      const item = JSON.parse(messages[1].content).paragraphs[0];
      assert.deepEqual(item.hits, ['180亿元']);
      assert.deepEqual(item.hits, ['180亿元']);
      if (++calls === 2) {
        assert.match(messages.at(-1).content, /DELETE the listed quantities/);
        assert.match(messages.at(-1).content, /180亿元/);
      }
      return {
        edits: [
          {
            line: 1,
            reason: '复核收入。',
            replacement: calls === 1 ? '据披露，' + draft : revised,
          },
        ],
      };
    },
  };
  const result = await repairClaims(
    { config: { llm }, followUp: '企业经营' },
    draft,
    evidence,
    audit,
    audit(draft),
    audit,
  );
  assert.equal(calls, 2);
  assert.equal(result?.content, revised);
});

test('a qualitative assertion must be repaired in its own paragraph and cannot borrow a subsequent citation', async () => {
  const { citationReview } =
    await import('../src/lib/agents/search/reportGrounding.ts');
  const sources = [
    {
      content: '公司披露，项目已量产，销量稳步上升。',
      metadata: { evidenceType: 'excerpt' },
    },
  ];
  const draft =
    '## 供给进度\n\n**该项目已量产。** 仍须考察客户是否持续复购 [1]。';
  const review = (text) => citationReview(text, sources).issues;
  const audit = () => [];
  const issues = review(draft);
  assert.match(issues[0], /该项目已量产/);
  for (const replacement of [
    '项目已量产 [1]。仍须考察客户是否持续复购。',
    '项目已量产。销量上升 [1]。',
  ]) {
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ messages }) {
        const [p] = JSON.parse(messages[1].content).paragraphs;
        assert.deepEqual(p.observations, issues);
        assert.equal(p.line, 3);
        assert.deepEqual(p.hits, []);
        assert.doesNotMatch(messages.at(-1).content, /DELETE the listed/);
        return { edits: [{ line: 3, reason: '检查量产依据。', replacement }] };
      },
    };
    const result = await repairClaims(
      { config: { llm }, followUp: '供给进度' },
      draft,
      sources[0].content,
      audit,
      issues,
      review,
      issues,
    );
    assert.equal(
      result?.content,
      replacement.startsWith('项目已量产 [1]')
        ? '## 供给进度\n\n' + replacement
        : undefined,
    );
  }
});

test('two disputed groups can be reconciled independently without streaming a failed second correction', async () => {
  for (const nextDispute of ['corrected', 'persistent']) {
    const { stream, calls } = await study({
      disputed: 'corrected',
      nextDispute,
      onReview(request, decision) {
        if (request.paragraphs) return { edits: [] };
        assert.deepEqual(
          request.disputed.map((d) => d.values),
          [['12345亿元'], ['65432万元']],
        );
        return decision;
      },
    });
    if (nextDispute === 'corrected') {
      const saved = await Array.fromAsync(stream);
      assert.equal(saved.length, 1);
      assert.doesNotMatch(saved[0].contentChunk, /12345|65432/);
      assert.match(saved[0].contentChunk, /若客户采用预付款/);
      assert.equal(calls.at(-1), 'editor');
    } else {
      await assert.rejects(stream.next(), /Report verification failed/);
      assert.ok(!calls.includes('editor'));
    }
    assert.equal(calls.filter((v) => v === '市场现状').length, 3);
    assert.equal(calls.filter((v) => v === '风险').length, 3);
    assert.equal(calls.filter((v) => v === 'correction').length, 2);
  }
});

test('an evidence-informed plan separates starting points from later inferences and rejects circular, missing or repeated steps', async () => {
  const {
    linkedSynthesisSchema,
    synthesisIssues,
    validateDesign,
    researchAgenda,
  } = await import('../src/lib/agents/search/reportDesign.ts');
  const first = {
    sectionIndex: 2,
    buildsOn: [],
    contribution: '确立同期温差的比较基准',
    finding: '树荫下路面更凉',
    explanation: '遮阴减少辐射',
    challenge: '铺装材料可能不同',
    implication: '只能判断路面温度',
    sourceIndices: [1],
  };
  const last = {
    sectionIndex: 4,
    buildsOn: [2],
    contribution: '判断路面温差能否转化为体感改善',
    finding: '无法判断人体热暴露',
    explanation: '行人同时受到湿度影响',
    challenge: '气流可能缓解湿度效应',
    implication: '需配对观测风速和湿度',
    sourceIndices: [2],
  };
  const issues = (overrides = {}) =>
    synthesisIssues(
      linkedSynthesisSchema.parse({
        answer: '有局部效应',
        tension: '地表温度和人体热暴露并不相同',
        chapters: [first, { ...last, ...overrides }],
      }),
      [2, 4],
      (i) => new Set([i / 2]),
    );
  assert.doesNotThrow(() => zodResponseFormat(linkedSynthesisSchema, 'plan'));
  assert.deepEqual(issues(), []);
  for (const buildsOn of [[1], [2, 2], [3], [4], [5], []])
    assert.ok(issues({ buildsOn }).length);
  for (const contribution of [first.contribution + '。', '', last.finding])
    assert.ok(issues({ contribution }).length);
  assert.ok(issues({ sourceIndices: [2, 2] }).length);
  const chapter = {
    question: '路面降温了吗？',
    comparison: '同时段无遮阴路面',
    alternative: '路面材质',
    evidence: '同期观测表',
    query: '路面热量',
  };
  const design = {
    question: '路树的作用',
    scope: '晴天',
    method: 'empirical',
    chapters: [chapter, { ...chapter, question: '路边温度如何变化？' }],
  };
  assert.match(
    validateDesign(
      design,
      ['路面', '温度'],
      '城市绿化',
      () => false,
      () => true,
    ),
    /same comparison/,
  );
  assert.match(
    researchAgenda(design, ['路面', '温度']),
    /路面.*路面降温了吗.*同时段无遮阴路面/,
  );
});

test('source selection shares its two-attempt limit between format and content, with no retry on transport failures', async () => {
  for (const mode of ['recovered', 'invalid', 'network']) {
    let calls = 0;
    const input = {
      followUp: 'Write a concise text only research report.',
      decision: { writing: { concise: true }, textOnly: true },
      chatHistory: [],
      config: {
        deepResearch: true,
        mode: 'quality',
        systemInstructions: '',
        llm: {
          modelId: 'gpt-4o',
          async generateObject({ messages }) {
            calls++;
            if (mode === 'network') throw new Error('transport interrupted');
            if (calls === 1 || mode === 'invalid') return { bogus: true };
            assert.match(messages.at(-1).content, /required JSON format/);
            return {
              facts: [
                {
                  sourceIndex: 1,
                  quote: primary,
                  passageIndex: 1,
                  subject: 'Company',
                  metric: 'Award',
                },
              ],
              forecast: null,
            };
          },
          async *streamText() {
            yield {
              contentChunk:
                '## Award\n\nThe issuer reported a contract award [1] (PDF p. 2).',
            };
          },
        },
      },
    };
    const run = () =>
      Array.fromAsync(
        writeReport(input, [source], {
          sections: ['Award'],
          forecastRequested: false,
          limitations: [],
        }),
      );
    if (mode === 'recovered') assert.equal((await run()).length, 1);
    else
      await assert.rejects(
        run,
        mode === 'network' ? /transport interrupted/ : /facts/,
      );
    assert.equal(calls, mode === 'network' ? 1 : 2);
  }
});
