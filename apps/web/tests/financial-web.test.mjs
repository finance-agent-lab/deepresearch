import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  financialCells,
  financialColumn,
} from '../src/lib/agents/search/financialTables.ts';

const source = (content, fields) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...fields },
});
const cells = (content, fields) =>
  financialCells(source(content, fields), 'audit');
const cover = '证券代码：002352证券简称：顺丰控股公告编号：2026-015';
const title = '顺丰控股股份有限公司2025年年度报告摘要';
const section =
  '（1）近三年主要会计数据和财务指标公司是否需追溯调整或重述以前年度会计数据?是?否';
const unit = '单位：人民币千元';
const dates = '| 2025年 | 2024年 | 本年比上年增减 | 2023年';
const balance = [
  dates.replaceAll('年', '年末'),
  '总资产 | 216,469,037 | 213,824,213 | 1.24% | 221,490,655',
  '归属于上市公司股东的净资产 | 99,309,488 | 91,993,286 | 7.95% | 92,790,344',
];
// Public annual summary, printed p.4. The archived extractor dropped
// boundaries inside the table but retained the grouping and percent signs.
const metrics = [
  '营业收入 | 308,226,647 | 284,420,059 | 8.37% | 258,409,403',
  '归属于上市公司股东的净利润 | 11,117,216 | 10,170,427 | 9.31% | 8,234,493',
  '归属于上市公司股东的扣除非经常性损益的净利润 | 9,263,786 | 9,145,506 | 1.29% | 7,133,730',
  '经营活动产生的现金流量净额 | 27,555,275 | 32,186,373 | -14.39% | 26,569,819',
];
const earnings = '基本每股收益（元/股） | 2.23 | 2.11 | 5.69% | 1.70';
const table = [section, unit, ...balance, dates, ...metrics, earnings];
const pack = (rows) => rows.join('').replace(/[ |]/g, '');
const old = [
  '[网页 第 39 段]',
  cover + title + '一、重要提示',
  '[网页 第 39 段]',
  '3、主要会计数据和财务指标' + pack(table),
].join('\n');

test('packed annual amounts require a literal native year, metric, scale and matching printed change', () => {
  const parsed = cells(old);
  assert.equal(parsed.length, 16);
  for (const row of metrics) {
    const [metric, current, prior, pct, oldest] = row.split(' | ');
    const series = parsed.filter((c) => c.metric === metric);
    assert.deepEqual(
      series.map((c) => [c.year, c.value, c.unit]),
      [
        ['2025', current, '千元'],
        ['2024', prior, '千元'],
        ['2025', pct.slice(0, -1), '%'],
        ['2023', oldest, '千元'],
      ],
    );
    assert.equal(financialColumn(series[2].label), 'change');
    for (const c of series) {
      assert.equal(c.row, pack([row]));
      assert.equal(c.issuer, '顺丰控股股份有限公司');
      assert.equal(c.listedName, '顺丰控股');
      assert.equal(c.packedAnnual, true);
      assert.equal(c.restated, undefined);
      assert.equal(c.partIndex, 1);
    }
  }
  assert.deepEqual(financialCells(source(old)), []);
});

test('packed rows generalize to a new issuer, date, unit and size, including a negative change', () => {
  const other = [
    '[网页 第 6 段]',
    '证券代码：123456证券简称：甲乙科技公告编号：2031-001甲乙科技股份有限公司2030年年度报告摘要',
    '[网页 第 6 段]',
    '近三年主要会计数据和财务指标单位：人民币万元2030年2029年本年比上年增减2028年营业收入12,00010,00020.00%8,000归属于上市公司股东的净利润1,8002,000-10.00%2,100基本每股收益（元/股）1.20',
  ].join('\n');
  const parsed = cells(other);
  assert.equal(parsed.length, 8);
  assert.equal(parsed[0].issuer, '甲乙科技股份有限公司');
  assert.equal(parsed[0].unit, '万元');
  assert.equal(parsed[1].year, '2029');
  assert.equal(parsed[6].value, '-10.00');
});

test('a malformed column, missing boundary or competing basis invalidates the packed table', () => {
  for (const [from, to] of [
    [cover, ''],
    ['证券简称：顺丰控股', '证券简称：甲乙科技'],
    [title, title.replace('年度', '半年度')],
    ['2025年末2024年末', '2024年末2025年末'],
    ['2025年2024年', '2025年2025年'],
    ['本年比上年增减', '本年比上年增减调整前调整后'],
    ['?是?否', '√是□否'],
    [unit, ''],
    [unit, '单位：美元'],
    [unit, '单位：人民币千元单位：人民币元'],
    ['归属于上市公司股东的净资产', '母公司净资产'],
    ['7.95%', '7.94%'],
    ['308,226,647', '308226647'],
    ['10,170,427', '10,170,427.00'],
    ['8.37%', '8.38%'],
    ['9.31%', '9.31'],
    ['-14.39%', '14.39%'],
    ['7,133,730', '7,133,7302,456'],
    ['基本每股收益', '末行截断'],
    ['营业收入', '营业收入\n[网页 第 39 段]\n'],
    ['3、主要', '母公司3、主要'],
    ['一、重要提示', '一、重要提示\n甲乙科技股份有限公司2025年年度报告摘要'],
  ]) {
    const changed = old.replace(from, to);
    assert.notEqual(changed, old, from);
    assert.deepEqual(cells(changed, { title }), [], from);
  }
  for (const fields of [
    { unverified: true },
    { method: 'vision' },
    { method: 'ocr' },
    { evidenceType: 'snippet' },
  ])
    assert.deepEqual(cells(old, fields), []);
  assert.deepEqual(cells(old.replace('第 39 段', '第 38 段')), []);
});

const intro = [
  '[网页 第 1 段]',
  cover,
  title,
  '一、重要提示',
  '[网页 第 42 段]',
  '股票简称 | 顺丰控股 | 順豐控股',
  '股票代码 | 002352 | 6936',
];
const quarters = [
  '[网页 第 89 段]',
  '加权平均净资产收益率 | 11.51% | 11.16% | 0.35% | 9.19%',
  '（2）分季度主要会计数据',
  unit,
  '| 第一季度 | 第二季度 | 第三季度 | 第四季度',
  '营业收入 | 69,849,924 | 77,008,250 | 78,402,808 | 82,965,665',
];
const web = [
  ...intro,
  '[网页 第 77 段]',
  ...table,
  '稀释每股收益（元/股） | 2.22 | 2.11 | 5.21% | 1.70',
  ...quarters,
].join('\n');
const owned = (text) => cells(text).filter((c) => c.listedName);

test('an explicit web cover binds only the annual panel and reconciled adjoining quarters', () => {
  const parsed = owned(web);
  assert.equal(parsed.length, 28);
  assert.ok(
    parsed.every(
      (c) =>
        c.issuer === '顺丰控股股份有限公司' &&
        c.listedName === '顺丰控股' &&
        !c.packedAnnual,
    ),
  );
  assert.equal(parsed.at(-1).year, '2025');
  assert.equal(parsed.at(-1).label, '第四季度');
  for (const bad of [
    web.replace('82,965,665', '82,965,664'),
    web.replace('第 89 段', '第 199 段'),
    web.replace('（2）分季度', '母公司统计\n（2）分季度'),
    web.replace(
      '分季度主要会计数据\n' + unit,
      '分季度主要会计数据\n单位：人民币万元',
    ),
  ])
    assert.ok(!owned(bad).some((c) => c.label.includes('季度')));
});

test('unrelated tables, duplicate titles, wrong stock codes and nested headers receive no issuer', () => {
  const duplicate = ['[网页 第 100 段]', unit, dates, metrics[0]].join('\n');
  assert.equal(owned(web + '\n' + duplicate).length, 28);
  for (const bad of [
    web.replace(cover, ''),
    web.replace('002352 |', '111111 |'),
    web.replace('股票简称 | 顺丰控股', '股票简称 | 甲乙科技'),
    web.replace(title, title + '\n甲乙科技股份有限公司2025年年度报告摘要'),
    web.replace('2025年年度报告摘要', '2024年年度报告摘要'),
    web.replace(section, section.replace('?是?否', '√是□否')),
    web.replace(dates, dates + '\n金额 | 占比 | 金额 | 占比'),
    web.replace(dates, dates + '\n调整前 | 调整后 | 调整前 | 调整后'),
  ])
    assert.ok(!owned(bad).some((c) => c.metric === '营业收入'));
});

test('one forward same-table marker keeps the selected original row in its own paragraph', () => {
  const pinned = [
    ...intro,
    '[网页 第 77 段]',
    section,
    unit,
    dates,
    '同表 [网页 第 84 段]',
    metrics[1],
  ].join('\n');
  const parsed = owned(pinned);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].row, metrics[1]);
  for (const bad of [
    pinned.replace('同表 ', ''),
    pinned.replace('第 84 段', '第 70 段'),
    pinned.replace('同表 ', '另一表 '),
    pinned.replace(section, ''),
    pinned.replace(dates, dates + '\n调整前 | 调整后 | 调整前 | 调整后'),
  ])
    assert.deepEqual(owned(bad), []);
});

test('a full-page issuer cannot propagate to another table outside the checked annual section', () => {
  const full = [
    cover,
    title,
    '3、主要会计数据和财务指标',
    ...table,
    '控股子公司统计',
    unit,
    dates,
    '营业收入 | 1,200 | 1,000 | 20.00% | 1,045',
  ].join('\n');
  assert.equal(owned(full).length, 24);
  const unrelated = cells(full).find((c) => c.value === '1,200');
  assert.equal(unrelated?.issuer, undefined);
  assert.equal(unrelated?.listedName, undefined);
});

test('direct annual amounts belong to the issuer on the structured and packed filings alike', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const pdf = [
    '[PDF 第 4 页]',
    '顺丰控股股份有限公司   2025   年年度报告摘要',
    '4',
    '3、主要会计数据和财务指标',
    '（1） 近三年主要会计数据和财务指标',
    unit,
    '2025   年末   2024   年末   本年末比上年末增减   2023   年末',
    '总资产   216,469,037   213,824,213   1.24%   221,490,655',
    '归属于上市公司股东',
    '的净资产   99,309,488   91,993,286   7.95%   92,790,344',
    '2025   年   2024   年   本年比上年增减   2023   年',
    '营业收入   308,226,647   284,420,059   8.37%   258,409,403',
  ].join('\n');
  for (const body of [old, web, pdf]) {
    const audit = createNumberAudit([source(body)], '快递行业', true);
    const amount =
      '2025年营业收入为308,226,647千元[1]' +
      (body === pdf ? '（PDF 第 4 页）' : '') +
      '。';
    for (const issuer of [
      '顺丰',
      '顺丰的',
      '顺丰控股',
      '顺丰控股股份有限公司',
      '根据顺丰年报，顺丰',
    ])
      assert.deepEqual(audit(issuer + amount), [], issuer + amount);
    for (const issuer of [
      '圆通',
      '圆通速递',
      '根据顺丰年报，圆通',
      '根据圆通年报，顺丰',
      '根据圆通年报，圆通',
    ])
      assert.ok(audit(issuer + amount).length, issuer + amount);
    for (const metric of [
      '分部营业收入',
      '营业收入同比增长',
      '上半年营业收入',
      '扣非归母净利润',
    ])
      assert.ok(
        audit('顺丰' + amount.replace('营业收入', metric)).length,
        metric,
      );
  }
});

test('an invalid annual panel cannot leak rates or percentages through the prose scanner', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const growth = (pct) => '顺丰2025年营业收入同比增长' + pct + '%[1]。';
  for (const body of [old, web]) {
    const audit = (content) =>
      createNumberAudit([source(content)], '快递行业', true);
    const check = audit(body);
    assert.deepEqual(check(growth('8.37')), []);
    for (const pct of ['7.95', '1.24', '11.51', '9.31', '5.69'])
      assert.ok(check(growth(pct)).length, pct);
    for (const damaged of [
      body.replace('8.37%', '8.38%'),
      body.replace('本年比上年增减', '调整后'),
    ]) {
      const review = audit(damaged);
      for (const pct of ['8.37', '8.38']) assert.ok(review(growth(pct)).length);
      assert.ok(review('顺丰2025年营业收入为308,226,647千元[1]。').length);
    }
  }
  assert.deepEqual(
    createNumberAudit(
      [source('顺丰2025年营业收入同比增长8.37%。')],
      '快递行业',
      true,
    )(growth('8.37')),
    [],
  );
});

test('rounded native amounts permit feasible printed changes without accepting reversed columns', () => {
  const row = (values) =>
    cells(
      [
        '[PDF 第 4 页]',
        title,
        unit,
        dates,
        '营业收入 | ' + values + ' | 80',
      ].join('\n'),
    ).map((c) => c.value);
  // 120.2 and 100.0 can print as 120 and 100 at this precision.
  assert.deepEqual(row('120 | 100 | 20.20%'), ['120', '100', '20.20', '80']);
  assert.deepEqual(row('120 | 100 | 21.50%'), []);
  assert.deepEqual(row('100 | 120 | 20.20%'), []);
  assert.deepEqual(row('-120 | 100 | -220.20%'), [
    '-120',
    '100',
    '-220.20',
    '80',
  ]);
  assert.deepEqual(row('120.00 | 100.00 | 20.20%'), []);
});

test('a repeated annual order is local to one source, one panel and one paragraph', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const claim =
    '顺丰年报摘要的合并财务表以**人民币千元**列报：2024年和2025年营业收入分别为284,420,059和308,226,647[1]。同一表、同一单位下，两年归母净利润分别为10,170,427和11,117,216[1]。两年扣非归母净利润分别为9,145,506和9,263,786[1]。';
  const audit = createNumberAudit([source(old), source(old)], '快递行业', true);
  assert.deepEqual(audit(claim), []);
  assert.deepEqual(audit('顺丰控股2025年营业收入为308,226,647千元[1]。'), []);
  assert.deepEqual(
    audit('顺丰控股2025年经营活动产生的现金流量净额同比下降14.39%[1]。'),
    [],
  );
  for (const invalid of [
    claim.replace('顺丰', '圆通'),
    claim.replace('两年归母', '两年扣非归母'),
    claim.replace('2024年和2025年', '2025年和2024年'),
    claim.replace('10,170,427和11,117,216', '11,117,216和10,170,427'),
    claim.replace('9,145,506和9,263,786', '9,263,786和9,145,506'),
    claim.replace('千元', '万元'),
    claim.replace('[1]', '[2]'),
    claim.replace('。同一表', '。另一段比较。 同一表'),
    claim.replace('。同一表', '。\n同一表'),
    '圆通2025年营业收入为308,226,647千元[1]。',
    '顺丰2024年营业收入为308,226,647千元[1]。',
    '顺丰2025年经营活动产生的现金流量净额同比增长14.39%[1]。',
    '顺丰2025年上半年营业收入为308,226,647千元[1]。',
    '顺丰2025年营业收入同比增长9.31%[1]。',
    '顺丰2025年分部营业收入为308,226,647千元[1]。',
  ])
    assert.ok(audit(invalid).length, invalid);
});

test('quarter amounts need their own issuer, year and reporting window in strict claims', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const audit = createNumberAudit([source(web)], '快递行业', true);
  const row = (owner) => owner + '营业收入为69,849,924千元[1]。';
  for (const owner of [
    '顺丰2025年第一季度',
    '顺丰控股2025年一季度',
    '顺丰2025年1—3月',
  ])
    assert.deepEqual(audit(row(owner)), [], owner);
  for (const owner of [
    '圆通2025年第一季度',
    '圆通2025年第一季度的',
    '圆通2025年1—3月',
    '顺丰2024年第一季度',
    '顺丰2025年',
    '顺丰2025年第二季度',
    '顺丰2025年全年',
  ])
    assert.ok(audit(row(owner)).length, owner);
  const corrupted = createNumberAudit(
    [source(web.replace('82,965,665', '82,965,664'))],
    '快递行业',
    true,
  );
  assert.ok(corrupted(row('顺丰2025年第一季度')).length);
});

test('an invalid annual heading or ticker never downgrades to an anonymous set of amounts', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  for (const damaged of [
    web.replace(title, title.replace('2025', '2024')),
    web.replace('股票代码 | 002352', '股票代码 | 990000'),
    web.replace('证券简称：顺丰控股', '证券简称：甲乙科技'),
    web.replace('2025年 | 2024年', '2026年 | 2024年'),
  ]) {
    const audit = createNumberAudit([source(damaged)], '快递行业', true);
    for (const claim of [
      '圆通2025年营业收入为308,226,647千元',
      '顺丰2025年营业收入为308,226,647千元',
      '圆通2025年营业收入同比增长8.37%',
      '顺丰2024年第一季度营业收入为69,849,924千元',
      '圆通2025年末总资产为216,469,037千元',
    ])
      assert.ok(audit(claim + '[1]。').length, claim);
  }
});
