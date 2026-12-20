import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  financialResearch,
  currentSeries,
  additionalSeries,
  productionRelease,
  published,
  financeInstructions,
} from '../src/lib/agents/search/financialResearch.ts';
import {
  cashComparisons,
  cashReversals,
  missingComparison,
  sectorBases,
  baselineIssues,
  checkFinancialLine,
  invalidSource,
} from '../src/lib/agents/search/financialReview.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
const design = { method: 'industry' };
const today = '2026-12-16';
const mandate = financialResearch('中国半导体', design, today);
const base = '国家统计局 2025 2024 集成电路 产量 亿块';
const metadata = {
  evidenceType: 'excerpt',
  url: 'https://www.stats.gov.cn/sj/zxfb/202601/t20260119_1962329.html',
};
const row =
  '2025年12月份规模以上工业生产主要数据\n指标 | 12月 | 1—12月\n绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）\n同表 [网页 第 79 段]\n集成电路（亿块） | 481 | 12.9 | 4843 | 10.9';
const original = { metadata, content: '[网页 第 19 段]\n' + row };
const selected = {
  sourceIndex: 1,
  quote: row,
  sectionIndex: 1,
  role: 'supporting',
};
test('the financial mandate separates sector, earnings, issuer, credit and valuation checks', () => {
  for (const [query, kind, pattern] of [
    ['中国半导体', 'sector', /overlapping/],
    ['利润与基本面', 'issuer', /working capital/],
    ['Q3 earnings', 'earnings', /pre-release consensus/],
    ['估值', 'valuation', /diluted/],
    ['偿债能力', 'credit', /covenants/],
  ]) {
    const m = financialResearch(query, design, today);
    assert.equal(m.kind, kind);
    assert.match(financeInstructions(m), pattern);
  }
  assert.equal(
    financialResearch('树荫与城市热岛', { method: 'empirical' }),
    undefined,
  );
  assert.equal(financialResearch('行业研究'), undefined);
  assert.equal(
    financialResearch(
      '行业研究，核实公司年报，不要目标价或DCF估值',
      design,
      today,
    ).kind,
    'sector',
  );
});
test('a planned monthly query takes one slot, without losing distinct series or dates', () => {
  const requested = '2026年11月 国家统计局 集成电路 产量 亿块 累计 同比';
  const original = '国家统计局 2026年11月 集成电路 产量 亿块 累计同比';
  assert.equal(additionalSeries(mandate, [original]), undefined);
  assert.equal(additionalSeries(mandate, [base, original]), undefined);
  for (const range of ['1—11月', '1月到11月', '01 至 11 月', '1-11月份']) {
    const planned = '国家统计局 2026年' + range + ' 集成电路 产量 亿块 同比';
    assert.equal(currentSeries(mandate, [planned]), requested);
    assert.equal(additionalSeries(mandate, [planned]), undefined);
    assert.equal(
      additionalSeries(mandate, [planned.replace('2026', '2025')]),
      requested,
    );
  }
  assert.equal(
    currentSeries(mandate, ['2026年4—11月 集成电路产量']),
    undefined,
  );
  for (const other of [
    original.replace('2026', '2025'),
    original.replace('11月', '10月'),
    original.replace('亿块', '万块'),
    original.replace('产量', '销量'),
    original.replace('累计', ''),
    original.replace('集成电路', '上海集成电路'),
  ])
    assert.equal(additionalSeries(mandate, [base, other]), requested);
  assert.equal(
    additionalSeries(mandate, [
      'chip output 2026-11',
      '2026-11 chip output year to date',
    ]),
    undefined,
  );
});
test('keep historical observations, publication cutoffs and month rollover distinct', () => {
  assert.equal(
    currentSeries(mandate, [base]),
    '2026年11月 国家统计局 集成电路 产量 亿块 累计 同比',
  );
  assert.equal(
    currentSeries(financialResearch('2024年行业研究', design, today), [base]),
    undefined,
  );
  assert.equal(currentSeries(mandate, ['某公司 年报 销量']), undefined);
  assert.equal(currentSeries(mandate, ['季度报告']), undefined);
  const january = financialResearch('截至2024年1月9日', design, today);
  assert.equal(january.cutoff, '2024-01-09');
  assert.match(currentSeries(january, [base]), /^2023年12月/);
  assert.equal(
    financialResearch('as of 2024-02', design, today).cutoff,
    '2024-02-29',
  );
  assert.equal(
    financialResearch('截止到2038年06月01日', design, today).cutoff,
    today,
  );
  assert.equal(published(original), '2026-01-19');
  assert.equal(
    published({
      metadata: {
        url: 'https://static.cninfo.com.cn/finalpage/2026-10-20/123.pdf',
        publishedDate: '2025-10-12',
      },
    }),
    '2026-10-20',
  );
  assert.equal(
    published({
      metadata: { url: 'https://stats.gov.cn.example.com/t20260101_1.html' },
    }),
    undefined,
  );
  assert.equal(
    published({ metadata: { ...metadata, fileId: 'x' } }),
    undefined,
  );
  assert.match(invalidSource(original, january), /截止/);
});
test('a selected annual row cannot disappear during copy editing, change sign, lose its unit or borrow a citation', () => {
  const b = sectorBases([original], [selected], mandate);
  assert.equal(b.length, 1);
  const line = '2025年1—12月，集成电路产量为4843亿块，同比增长10.9% [1]。';
  assert.deepEqual(baselineIssues(line, b), []);
  assert.deepEqual(createNumberAudit([original], '中国半导体', true)(line), []);
  for (const bad of [
    '集成电路产量增长 [1]。',
    line.replace('4843', '481'),
    line.replace('增长', '下降'),
    line.replace('1—12', '12'),
    line.replace('亿块', '亿元'),
    line.replace('[1]', '[2]'),
    line.replace('10.9', '110.9'),
    line.replace('10.9', '-10.9'),
    '~~~\n' + line + '\n~~~',
    line.replace('% [1]', '%。另一件事 [1]'),
  ])
    assert.ok(baselineIssues(bad, b).length, bad);
  for (const change of [{ quote: '标题' }, { role: 'counter' }])
    assert.deepEqual(
      sectorBases([original], [{ ...selected, ...change }], mandate),
      [],
    );
  assert.deepEqual(
    sectorBases(
      [{ ...original, metadata: { ...metadata, url: 'https://example.org' } }],
      [selected],
      mandate,
    ),
    [],
  );
});
test('the review binds a contiguous passage to the cited physical page and rejects template-only pages', () => {
  const quote = '经营活动现金流量净额为正。';
  const pdf = {
    metadata: { ...metadata, url: 'https://example.org/a.pdf' },
    content: '[PDF 第 2 页]\n' + quote + '\n[PDF 第 3 页]\n其中包括预付款。',
  };
  const review = {
    verdict: 'supported',
    sourceIndex: 1,
    page: 2,
    quote,
    basis: '财务报告',
    reversal: '核对预付款',
  };
  const line = '现金流为正 [1]（PDF 第 2 页）。';
  assert.equal(checkFinancialLine(line, review, [pdf], mandate), undefined);
  for (const change of [
    { quote: quote + '其中包括预付款。' },
    { page: 3 },
    { sourceIndex: 2 },
    { quote: '22' },
    { basis: '' },
    { reversal: '' },
  ])
    assert.ok(
      checkFinancialLine(line, { ...review, ...change }, [pdf], mandate),
    );
  const shell = {
    metadata: { ...metadata, title: '国内手机市场运行分析报告' },
    content: '[网页 第 1 段]\n请启用 JavaScript\n国内手机市场 运行分析报告',
  };
  assert.ok(invalidSource(shell, mandate));
  assert.equal(
    invalidSource(
      { ...shell, content: shell.content + '\n全年销量增长。' },
      mandate,
    ),
    undefined,
  );
  for (const bad of [
    { ...pdf, metadata: { ...metadata, evidenceType: 'snippet' } },
    { ...pdf, content: pdf.content.replace(quote, '[OCR 待核]\n' + quote) },
  ])
    assert.ok(checkFinancialLine(line, review, [bad], mandate));
  const gap = {
    ...review,
    verdict: 'disclosed_gap',
    sourceIndex: 0,
    page: 0,
    quote: '',
  };
  assert.ok(checkFinancialLine('交易未披露。', gap, [], mandate));
  assert.equal(
    checkFinancialLine('未披露合同，无法判断价格。', gap, [], mandate),
    undefined,
  );
});
test('match Q3 and nine-month revenue to cash only on the same native table, including an actual reversal', () => {
  const table = [
    '[PDF 第 3 页]',
    '甲公司2025年第三季度报告',
    '单位：千元 币种：人民币',
    '项目   本报告期',
    '本报告期比',
    '上年同期增',
    '减变动幅度',
    '(%)',
    '年初至报告',
    '期末',
    '年初至报告',
    '期末比上年',
    '同期增减变',
    '动幅度(%)',
    '营业收入   3,200   22.1   6,300   17.8',
    '经营活动产生的现金流量净额   121   -5.7   199   20.8',
  ].join('\n');
  const compare = (content) =>
    cashComparisons([{ content, metadata }], mandate);
  assert.deepEqual(
    compare(table).map((r) => [
      r.period,
      r.revenueGrowth,
      r.cashGrowth,
      r.cashRelativeToRevenue,
    ]),
    [
      ['2025-7-9月', 22.1, -5.7, 'slower'],
      ['2025-1-9月', 17.8, 20.8, 'faster'],
    ],
  );
  const facts = [{ sectionIndex: 2, quote: table, sourceIndex: 1, page: 3 }];
  const [signal] = cashReversals(compare(table), facts);
  assert.match(signal.text, /下降5.7%.*单季低于营收，累计则高于营收/);
  const audit = createNumberAudit(
    [{ content: table, metadata }],
    '研究甲公司',
    true,
  );
  assert.deepEqual(audit(signal.text), []);
  const cited = '经营现金流增速有变化 [1]（PDF 第 3 页）。';
  const draft = '## 摘要\n\n' + cited + '\n\n## 回款\n\n' + cited;
  const headings = ['摘要', '回款'];
  assert.equal(missingComparison(draft, signal, headings), 6);
  const prior = [
    '| 报告期 | 营业收入同比（%） | 经营活动现金流量净额同比（%） | 依据 |',
    '|---|---:|---:|---|',
    '| 2025年1—9月 | 17.8 | 20.8 | [1]（PDF 第 3 页） |',
    '| 2025年7—9月 | 22.1 | -5.7 | [1]（PDF 第 3 页） |',
  ].join('\n');
  assert.equal(missingComparison(draft, signal, headings, prior), undefined);
  for (const other of [
    prior.replace('-5.7', '5.7'),
    prior.replace('3 页', '4 页'),
    prior.replace('同比（%）', '（元）'),
  ])
    assert.equal(missingComparison(draft, signal, headings, other), 6);
  assert.equal(
    missingComparison(draft + '\n\n' + signal.text, signal, headings),
    undefined,
  );
  assert.equal(
    missingComparison(draft.replace('回款', '其他'), signal, headings),
    undefined,
  );
  assert.deepEqual(cashReversals(compare(table), []), []);
  assert.deepEqual(
    cashReversals(compare(table.replace('-5.7', '27.9')), facts),
    [],
  );
  for (const bad of [
    table.replace('经营活动', '[PDF 第 4 页]\n经营活动'),
    table.replace('经营活动', '投资活动'),
    table.replace('千元', '美元'),
    table.replace('甲公司', '[OCR 待核]\n甲公司'),
  ])
    assert.deepEqual(compare(bad), []);
});

test('only unresolved current industrial queries seek the original release and reveal no topic in the extra query', () => {
  const sent = ['国家统计局 2026年11月 电池产量 万只 规模以上工业 累计同比'];
  const release = '国家统计局 2026年11月份规模以上工业增加值 主要产品产量';
  const current = {
    ...original,
    content: original.content
      .replaceAll('12月', '11月')
      .replace('2025', '2026'),
  };
  assert.equal(productionRelease(mandate, sent, [original]), release);
  assert.equal(productionRelease(mandate, sent, [current]), undefined);
  assert.equal(
    productionRelease(mandate, sent, [
      {
        ...current,
        metadata: { ...metadata, url: 'https://stats.gov.cn.example.org/' },
      },
    ]),
    release,
  );
  assert.equal(productionRelease(mandate, [...sent, release], []), undefined);
  assert.equal(
    productionRelease({ ...mandate, current: false }, sent, []),
    undefined,
  );
  for (const q of [
    base,
    '国家统计局 2026年10月 电池产量 万台',
    '国家统计局 2026年11月 农业粮食产量 万吨',
    '国家统计局 2026年11月 乘用车销量 万辆',
    '2026年11月 工业产量 企业公告',
  ])
    assert.equal(productionRelease(mandate, [q], []), undefined);
});
