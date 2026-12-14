import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  rankSnippets,
  selectExcerpt,
  snippets,
} from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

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
const { selectEvidence } = await import('../src/lib/agents/search/evidence.ts');
hooks.deregister();

test('deferred sources compete with repetitive searches and the gap audit receives requested subtopics', async () => {
  const quote = '样本服务2024年已有正式结算。';
  const plan = {
    topic: '样本服务',
    market: '行业 收入 历史',
    industry: '服务 设备 存量',
    filings: ['甲厂 年度报告 2025', '乙厂 年度报告 2025', '丙厂 年度报告 2025'],
    checks: [
      '松林 车站 检修 合同 结算 数据',
      '样本服务 每台 价格 合同期限',
      'password=secret',
    ],
    sections: ['规模'],
    forecastRequested: true,
  };
  const calls = [];
  const llm = {
    async generateObject({ messages, schema }) {
      if (!schema.shape.coverage) return plan;
      const payload = JSON.parse(messages.at(-1).content.split('\n')[0]);
      assert.deepEqual(payload.subtopics, ['1.1 设备数与年费', '### 复购率']);
      assert.doesNotMatch(JSON.stringify(payload), /password=|private.test/);
      return {
        coverage: [{ sectionIndex: 1, sourceIndex: 1, quote, gap: '缺口' }],
        queries:
          calls.length === 2
            ? [
                '车站 松林 检修 结算 合同 数据',
                '样本服务 复购率',
                '样本服务 结算机构',
              ]
            : [],
      };
    },
  };
  await researchReport(
    { emitBlock() {} },
    {
      config: { llm, mode: 'quality', fileIds: [], sources: ['web'] },
      chatHistory: [],
      followUp: '## 规模\n1.1 设备数与年费\n### 复购率\n1.2 user@private.test',
    },
    async (_id, tool, { queries }) => {
      assert.equal(tool, 'web_search');
      calls.push(queries);
      return {
        type: 'search_results',
        results: [
          {
            content: quote,
            metadata: { url: 'https://example.org/a', evidenceType: 'excerpt' },
          },
        ],
      };
    },
  );
  assert.equal(calls.length, 3);
  assert.ok(calls.every((batch) => batch.length <= 3));
  assert.deepEqual(calls[2], [
    '样本服务 复购率',
    plan.checks[1],
    '样本服务 结算机构',
  ]);
});

test('a primary filing outranks commentary and preserves segment and cash rows within the same excerpt budget', () => {
  const q = '样本集团 2025年年度报告 分行业收入 经营现金流';
  const candidates = snippets(q, [
    {
      title: '样本集团 2025年年度报告点评',
      url: 'https://a.example/commentary',
    },
    {
      title: '样本集团 2025年年度报告摘要',
      url: 'https://b.example/digest.pdf',
    },
    { title: '样本集团 2025年年度报告', url: 'https://b.example/full.pdf' },
  ]);
  assert.equal(rankSnippets(candidates, [1, 0.8, 0.7], true)[0], candidates[2]);
  const header = '样本集团 2025年年度报告';
  const full = [
    ...Array.from(
      { length: 16 },
      (_, i) =>
        '[PDF 第 ' +
        (i + 1) +
        ' 页]\n' +
        header +
        '\n' +
        q +
        '。\n' +
        '其他内容'.repeat(92),
    ),
    '[PDF 第 20 页]\n' +
      header +
      '\n单位：元\n经营活动产生的现金流量净额   1,238.12   979.00',
    '[PDF 第 21 页]\n' +
      header +
      '\n主营业务分产品\n单位：元\n分产品   营业收入   毛利率（%）\n软件   567.80   11.25',
  ].join('\n');
  const excerpt = selectExcerpt(full, q, 1100);
  assert.ok(excerpt.length <= 1100);
  assert.match(excerpt, /第 20 页[\s\S]*1,238\.12/);
  assert.match(excerpt, /第 21 页[\s\S]*毛利率[\s\S]*软件   567.80/);
});

test('an original table late in the result list keeps its rows without losing coverage or increasing the budget', () => {
  const sources = Array.from({ length: 31 }, (_, i) => ({
    content: '文字'.repeat(2000),
    metadata: {
      title: '行业消息',
      url: 'https://example.org/' + i,
      evidenceType: 'excerpt',
    },
  }));
  const filing = {
    content: '[PDF 第 8 页]\n' + '其他'.repeat(1700) + '\n营业收入 135.66 万元',
    metadata: {
      title: '样本年度报告',
      url: 'https://example.org/annual.pdf',
      evidenceType: 'excerpt',
    },
  };
  const selected = selectEvidence([[...sources, filing]], 'quality');
  assert.equal(selected.length, 32);
  assert.equal(selected.at(-1).content, filing.content);
  assert.ok(selected.reduce((n, s) => n + s.content.length, 0) <= 48000);
});

test('a cover needs no invented evidence or empty-gap correction, while factual sections still require support', () => {
  const quote = '公司年度报告全文披露经营情况。';
  const sources = [{ content: quote, metadata: { evidenceType: 'excerpt' } }];
  const empty = { sectionIndex: 1, sourceIndex: 0, quote: '', gap: '' };
  const supported = { sectionIndex: 2, sourceIndex: 1, quote, gap: '' };
  for (const title of ['封面页', '封面', '扉页', 'Cover page', 'Title page']) {
    const check = (a, b) =>
      validateCoverage({ coverage: [a, b] }, [title, '公司'], sources);
    assert.equal(check(empty, supported), undefined);
    assert.match(
      check({ ...empty, quote: '表面数据' }, supported),
      /Section 1/,
    );
    assert.match(check(empty, { ...empty, sectionIndex: 2 }), /Section 2/);
    assert.match(
      check(empty, { ...supported, quote: '拼凑不存在的内容' }),
      /Section 2/,
    );
  }
  assert.match(
    validateCoverage({ coverage: [empty] }, ['封面公司分析'], sources),
    /Section 1/,
  );
});
