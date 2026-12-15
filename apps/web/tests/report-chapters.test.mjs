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
const { researchReport, validateCoverage } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { writeReport, chartIssues } =
  await import('../src/lib/agents/search/reportWriter.ts');
const { sectionEvidenceIssues } =
  await import('../src/lib/agents/search/reportEditor.ts');
hooks.deregister();

const sections = ['封面页', '市场现状', '竞争判断', '风险', '免责声明'];
const primary = '甲公司公告已取得本项目中标通知书。';
const counter = '合同尚未签署，客户也未安排验收。';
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
  assert.equal(validateCoverage({ coverage }, sections, [source]), undefined);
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
  ].map((section) => ({ section, supporting: [], counter: [], gap: '' }));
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

async function study({ invalidReview = false, invalidDraft = false } = {}) {
  const calls = [];
  const llm = {
    async generateObject({ schema, messages }) {
      // Strict schema conversion is local and does not contact a provider.
      const shape = zodResponseFormat(schema, 'study').json_schema.schema
        .properties;
      if (shape.sections) {
        calls.push('plan');
        return plan;
      }
      if (shape.coverage) {
        calls.push('coverage');
        return { coverage };
      }
      if (shape.facts) {
        calls.push('facts');
        assert.ok(shape.facts.items.required.includes('sectionIndex'));
        assert.match(messages[1].content, /未披露同类项目实付价格/);
        return {
          forecast: null,
          facts: [
            {
              sourceIndex: 1,
              passageIndex: 2,
              subject: '伪造的主体',
              metric: '伪造的标签',
              sectionIndex: 2,
              role: 'counter',
            },
          ],
        };
      }
      calls.push('editor');
      const { chapters, manuscript } = JSON.parse(messages[1].content);
      assert.deepEqual(
        chapters.map((c) => c.section),
        sections.slice(1, 4),
      );
      assert.equal(chapters[0].counter[0].quote, counter);
      assert.equal(chapters[1].gap, gap);
      assert.equal(manuscript[chapters[1].eligibleLines[0] - 1].text, gap);
      return {
        edits: [],
        blockers: [],
        notes: ['已区分中标与签约。'],
        chapterChecks: chapters.map((c, i) => ({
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
      if (assigned[0].section === '封面页') {
        assert.deepEqual(
          assigned.map((c) => c.section),
          ['封面页'],
        );
        yield { contentChunk: '## 封面页\n\n公司项目研究' };
      } else if (assigned[0].section === '市场现状') {
        assert.deepEqual(
          assigned.map((c) => c.section),
          ['市场现状', '竞争判断'],
        );
        assert.equal(assigned[0].supporting[0].page, 2);
        assert.deepEqual(assigned[0].counter, [
          { sourceIndex: 1, page: 5, quote: counter },
        ]);
        assert.doesNotMatch(prompt, /伪造的主体|伪造的标签/);
        yield {
          contentChunk:
            '## 市场现状\n\n甲公司已中标[1]（PDF 第 2 页），尚未签约[1]（PDF 第 5 页）。\n\n## 竞争判断\n\n' +
            (invalidDraft ? '行业领先。' : gap),
        };
      } else {
        yield {
          contentChunk:
            '## 风险\n\n尚未安排验收[1]（PDF 第 5 页）。\n\n## 免责声明\n\n仅供研究。',
        };
      }
    },
  };
  const input = {
    followUp: '仅基于附件写一份纯文本行业研究报告',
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
      return { type: 'search_results', results: [source] };
    },
  );
  assert.equal(report.sectionEvidence[1].supporting[0].page, 2);
  assert.deepEqual(report.sectionEvidence[2].supporting, []);
  assert.equal(report.sectionEvidence[3].supporting[0].page, 5);
  return { stream: writeReport(input, searchFindings, report), calls };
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
    '````echarts\n{}\n````',
    '```\nechart\n{}\n```',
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
