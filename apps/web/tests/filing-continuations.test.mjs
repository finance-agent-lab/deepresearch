import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import { evidencePassages } from '../src/lib/utils/pdfEvidence.ts';

const page = (n, title, ...lines) =>
  ['[PDF 第 ' + n + ' 页]', title, n + '   /   21', ...lines].join('\n');
const source = (content, title, other = {}) => ({
  content,
  metadata: { title, evidenceType: 'excerpt', ...other },
});
const check = (src) => {
  const audit = createNumberAudit([src], '核对现金流和同比', true);
  return (line, page) =>
    !audit(line + ' [1]（PDF 第 ' + page + ' 页）。').length;
};
const annual = '甲公司2025 年年度报告';
const summary = annual + '摘要';
const quarter = '甲公司2026 年第三季度报告';
const analysis = [
  '1、利润表及现金流量表相关科目变动分析表',
  '单位：元   币种：人民币',
  '科目   本期数   上年同期数   变动比例',
  '（%）',
  '经营活动产生的现金流量净额   4,652.00   5,834.00   -20.26',
  '处置固定资产、 无形资产和其他',
  '长期资产收回的现金净额   52.00   19.00   173.68',
];
const purchases = [
  '购建固定资产、 无形资产和其他',
  '长期资产支付的现金   6,298,299,227.33   4,590,796,086.04   37.19',
];
const panels = [
  {
    title: annual,
    n: 15,
    head: analysis,
    rows: purchases,
    good: [
      '2025年购建固定资产、无形资产和其他长期资产支付的现金增加37.19%',
      '甲公司2024年购建长期资产支付的现金为4,590,796,086.04元',
    ],
    bad: [
      '2025年经营现金流同比增长37.19%',
      '2025年支付职工薪酬同比增长37.19%',
      '2025年购建长期资产支付的现金同比下降37.19%',
      '2025年购建长期资产支付的现金为4,590,796,086.04元',
      '2025年购建长期资产支付的现金为6,298,299,227.33万元',
    ],
    corrupt: [
      ['变动比例', '变动金额'],
      ['人民币', '美元'],
      ['上年同期数', '本期数'],
      ['37.19', '37.29'],
      ['无形资产和其他\n长期资产支付', '其他\n长期资产支付'],
      ['37.19', '37.19   8.83'],
    ],
  },
  {
    title: summary,
    n: 5,
    head: [
      '单位：元   币种：人民币',
      '2025 年   2024年',
      '本年比上',
      '年',
      '增减(%)',
      '2023年',
      '营业收入   9,203.00   7,355.00   25.13   5,760.00',
      '归属于上市公司股东的',
      '扣除非经常性损益的净',
      '利润',
      '1,469.00   1,030.00   42.62   27.00',
      '表格 | 单位：元 | 营业收入 | 2025年：9,203.00',
    ],
    rows: [
      '经营活动产生的现金流',
      '量净额   2,128,504,212.49   2,032,230,237.01   4.74   1,186,749,309.93',
    ],
    good: [
      '2025年全年经营活动现金流量净额同比增长4.74%',
      '2023年经营现金流为1,186,749,309.93元',
    ],
    bad: [
      '2025年第三季度经营现金流同比增长4.74%',
      '2025年投资活动现金流量净额同比增长4.74%',
      '2024年经营现金流为1,186,749,309.93元',
      '2025年经营现金流为4.74元',
    ],
    corrupt: [
      ['2024年', '2021年'],
      ['增减(%)', '增减'],
      ['2,032,230', '2,302,230'],
      ['   1,186,749,309.93', ''],
      ['4.74', '4.75'],
    ],
  },
  {
    title: quarter,
    n: 3,
    head: [
      '项目名称   变动比例',
      '（%）   主要原因',
      '营业收入_本报告期   225.65',
      '产品销售增长',
      '营业收入_年初至报告期末   197.11',
      '表格 | 总资产 | 本报告期末：120.00',
    ],
    rows: [
      '利润总额_本报告期   798.62',
      '经营活动产生的现金流量净额_',
      '本报告期   386.47   主要是销售收入增长， 销售回款与采购支出',
      '的净额增加所致 经营活动产生的现金流量净额_',
      '年初至报告期末   463.81',
    ],
    good: [
      '2026年第三季度经营活动现金流量净额同比增长386.47%，前三季度累计同比增长463.81%',
      '2026年前三季度经营现金流净额同比增长463.81%',
    ],
    bad: [
      '2026年前三季度经营现金流同比增长386.47%',
      '2026年第三季度经营现金流同比增长463.81%',
      '本报告期经营现金流同比增长463.81%',
      '累计经营现金流同比增长386.47%',
      '2026年前三季度营业收入同比增长463.81%',
    ],
    corrupt: [
      ['变动比例', '变动金额'],
      ['主要原因', '原因'],
      ['（%）', '（元）'],
      ['本报告期   386.47', '本报告期   386.47   1.23'],
      ['所致 经营活动', '所致 推测经营活动'],
      ['所致 经营活动', '所致\n（一）其他事项\n经营活动'],
      ['年初至报告期末   463.81', '本报告期   463.81'],
    ],
  },
];

for (const { title, n, head, rows, good, bad, corrupt } of panels) {
  const first = page(n - 1, title, ...head);
  const next = page(n, title, ...rows);
  const content = first + '\n' + next;
  test(
    title +
      ' retains page-specific units and periods through two excerpt budgets',
    () => {
      const noise = '主营业务说明及风险提示。'.repeat(42);
      const full = [
        page(1, title, ...Array(8).fill(noise)),
        page(n - 1, title, noise, ...head),
        next,
        noise,
        '单位：万元',
        noise,
      ].join('\n');
      const selected = selectExcerpt(full, title, 4000);
      const resized = selectExcerpt(selected, title, 800);
      assert.ok(selected.length <= 4000 && resized.length <= 800);
      for (const excerpt of [content, selected, resized]) {
        const src = source(excerpt, title);
        const verify = check(src);
        const parts = evidencePassages(src);
        for (const cell of financialCells(src, 'audit')) {
          assert.ok(parts[cell.partIndex].text.includes(cell.row));
        }
        for (const line of good) assert.ok(verify(line, n), line);
        for (const line of bad) assert.ok(!verify(line, n), line);
        assert.ok(!verify(good[0], n - 1));
        assert.ok(!verify('乙公司' + good[0], n));
        assert.ok(!verify(good[0].replace(/^\d{4}/, '2021'), n));
      }
    },
  );

  test(title + ' rejects broken page continuity and ambiguous evidence', () => {
    const rejects = (src) => assert.ok(!check(src)(good[0], n), src.content);
    for (const damaged of [
      next,
      content.replace('甲公司', '乙公司'),
      content.replace(title, title.replace(/202\d/, '2022')),
      content.replace(' /   21', ' /   22'),
      content.replace('[PDF 第 ' + (n - 1), '[PDF 第 ' + (n - 2)),
      first + '\n[视觉识别 待核]\n未复核\n' + next,
      first + '\n' + next.replace(title, '[OCR 待核]\n' + title),
      first + '\n单位：美元\n' + next,
      ...corrupt.map(([from, to]) => content.replace(from, to)),
    ])
      rejects(source(damaged, title));
    for (const override of [
      { title: title.replace('甲', '乙') },
      { method: 'ocr' },
      { method: 'vision' },
      { unverified: true },
      { evidenceType: 'snippet' },
    ])
      rejects(source(content, title, override));
  });
}

test('a clipped analysis page requires independent identical running titles and its explicit caption', () => {
  const header = ['[PDF 第 14 页]', ...analysis].join('\n');
  const right = page(15, annual, ...purchases);
  const pair = header + '\n' + right;
  const full = page(1, annual, '甲公司', '2025 年年度报告') + '\n' + pair;
  const verify = (text) => check(source(text, annual))(panels[0].good[0], 15);
  assert.ok(verify(full));
  assert.ok(!verify(pair));
  assert.ok(!verify(full.replace('甲公司', '乙公司')));
  assert.ok(!verify(full.replace('\n甲公司\n', '\n乙公司\n')));
  assert.ok(!verify(full.replace(analysis[0], '另一张表')));
});

const yoyHeader = [
  '| 公司及观察期 | 营业收入同比 | 经营活动现金流量净额同比 |',
  '|---|---:|---:|',
].join('\n');

test('the native half-year heading survives both budgets, even for a quarterly search', () => {
  const title = '甲公司2026 年半年度报告';
  const query = '甲公司 2026年 第三季度报告 存货 现金流';
  const unit = '单位：元 币种：人民币';
  const panel = [
    '主要会计数据   本报告期',
    '（1－6月）   上年同期   本报告期比上',
    '年同期增减(%)',
    '营业收入   7,261,927,577.24   6,335,766,076.23   14.62',
    '归属于上市公司股东的扣除非',
    '经常性损益的净利润   270,743,388.49   268,946,130.23   0.67',
    '经营活动产生的现金流量净额   292,220,545.96   332,383,390.07   -12.08',
  ];
  const noise = '报告期内变更情况查询索引。'.repeat(31);
  const full = [
    page(1, title, ...Array(10).fill(noise)),
    page(6, title, noise, unit, ...panel, '本报告期末   上年度末', noise),
  ].join('\n');
  const first = selectExcerpt(full, query, 4000);
  const second = selectExcerpt(first, query, 800);
  const table =
    yoyHeader +
    '\n| 甲公司，2026年1—6月 | +14.62% [1]（PDF 第 6 页） | −12.08% [1]（PDF 第 6 页） |';
  const audit = (content) =>
    createNumberAudit([source(content, title)], query, true);
  assert.ok(first.length <= 4000 && second.length <= 800);
  for (const excerpt of [first, second]) {
    const verify = audit(excerpt);
    assert.deepEqual(verify(table), []);
    assert.deepEqual(verify(table.replace(' [1]（PDF 第 6 页）', '')), []);
    assert.deepEqual(
      verify('2026年上半年营业收入为7,261,927,577.24元[1]（PDF 第 6 页）。'),
      [],
    );
    assert.ok(
      verify('2026年上半年营业收入为7,261,927,577.24万元[1]（PDF 第 6 页）。')
        .length,
    );
    for (const line of [
      table.replace('甲公司', '乙公司'),
      table.replace('2026年', '2025年'),
      table.replace('1—6月', '1—9月'),
      table.replace('1—6月', '第三季度'),
      table.replace('−12.08%', '+12.08%'),
      table.replace('−12.08%', '+14.62%'),
      table.replace('+14.62%', '−12.08%'),
      table.replace('第 6 页', '第 7 页'),
    ])
      assert.ok(verify(line).length, line);
  }
  for (const damaged of [
    page(6, title, ...panel),
    '[PDF 第 6 页]\n' + panel.join('\n'),
    second.replace('人民币', '美元'),
    second.replace('1－6月', '1－9月'),
    second.replace('同期增减(%)', '同期增减'),
    second.replace(unit, '[OCR 待核]\n' + unit),
    second.replace(unit, '[PDF 第 7 页]\n' + unit),
  ])
    assert.ok(audit(damaged)(table).length, damaged);
});

test('a Markdown growth table retains the row period and the citation for each individual column', () => {
  const { head, rows } = panels[1];
  const content = page(4, summary, ...head) + '\n' + page(5, summary, ...rows);
  const verify = createNumberAudit(
    [source(content, summary)],
    '核查年报',
    true,
  );
  const row =
    '| 甲公司，2025年全年 | +25.13% [1]（PDF 第 4 页） | +4.74% [1]（PDF 第 5 页） |';
  const table = yoyHeader + '\n' + row;
  assert.deepEqual(verify(table), []);
  assert.ok(
    verify(
      table
        .replace('第 4 页', '第 5 页')
        .replace('4.74% [1]（PDF 第 5 页', '4.74% [1]（PDF 第 4 页'),
    ).length,
  );
  assert.ok(verify(table.replace('营业收入同比', '经营现金流同比')).length);
  assert.ok(
    verify(table.replace('经营活动现金流量净额同比', '营业收入同比')).length,
  );
  assert.ok(verify(table.replace('2025年全年', '2025年上半年')).length);
});
