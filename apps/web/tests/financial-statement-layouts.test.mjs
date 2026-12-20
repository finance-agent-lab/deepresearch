import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const title = '甲公司2024年年度报告';
const page = '[PDF 第 6 页]';
const source = (...lines) => ({
  content: [page, ...lines].join('\n'),
  metadata: { evidenceType: 'excerpt', title },
});
const filing = (...lines) =>
  source(...lines, '[PDF 第 7 页]', title, '[PDF 第 9 页]', title);
function check(src, good, bad) {
  const audit = createNumberAudit([src], '年度经营情况', true);
  const run = (line) => audit(line + ' [1]（PDF 第 6 页）。');
  for (const line of good) assert.deepEqual(run(line), [], line);
  for (const line of bad) assert.ok(run(line).length, line);
}

test('quarter and year-to-date pairs never lend each other a level, rate, metric or period', () => {
  const table = [
    '甲公司2025 年第三季度报告',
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
    '归属于上市公司股东的扣除非经常性',
    '损益的净利润',
    '123   9.2   209   33.5',
    '经营活动产生的现金流量净额   121   -5.7   199   20.8',
  ].join('\n');
  const src = source(table);
  assert.equal(financialCells(src).length, 12);
  check(
    src,
    [
      '2025年第三季度营收为320万元，同比增长22.1%',
      '2025年前三季度营业收入为6,300千元，同比增长17.8%',
      '2025年1—9月扣非归母净利润为209千元',
      '2025年第三季度经营现金流同比下降5.7%',
      '2025年前三季度经营现金流同比增长20.8%',
    ],
    [
      '2025年第三季度营收为6,300千元',
      '2025年前三季度营收同比增长22.1%',
      '2025年前三季度经营现金流同比增长17.8%',
      '2024年第三季度营收为3,200千元',
      '2025年第三季度经营现金流同比增长5.7%',
      '2025年1—9月归母净利润为209千元',
    ],
  );
  for (const bad of [
    table.replace('第三季度报告', '年度报告'),
    table.replace('期末比上年', '期末较上年'),
    table.replace('同期增减变', '同期增减变\n' + page),
    table.replace('动幅度(%)', '动幅度'),
    table.replace('   6,300', ''),
  ])
    assert.equal(financialCells(source(bad)).length, 0);
});

test('a wrapped variance unit binds to that column alone, dated by repeated identical filing headers', () => {
  const table = [
    '单位：元 币种：人民币',
    '科目   本期数   上年同期数   变动比例',
    '（%）',
    '营业成本   1,400   1,200   16.67',
    '经营活动产生的现金流量净额   875   1000   -12.50',
  ];
  const src = filing(...table);
  check(
    src,
    ['2024年经营现金流为875元，同比下降12.50%', '2023年经营现金流为1000元'],
    [
      '2023年经营现金流为875元',
      '2024年经营现金流为1000元',
      '2024年营业成本同比下降12.50%',
      '2024年经营现金流为-12.50元',
    ],
  );
  for (const changed of [
    source(...table),
    source(...table, '[PDF 第 7 页]', title, '[PDF 第 7 页]', title),
    source(
      ...table,
      '[PDF 第 7 页]',
      title,
      '[PDF 第 9 页]',
      title,
      '[PDF 第 10 页]',
      title.replace('2024', '2023'),
    ),
    { ...src, metadata: { ...src.metadata, title: '2025年披露' } },
  ])
    assert.ok(financialCells(changed).every((cell) => !cell.year));
});

test('a wrapped four-column annual header keeps its earliest year after the variance column', () => {
  const table = [
    '单位：元   币种：人民币',
    '主要会计数据   2024年   2023年',
    '本期比上年',
    '同期增减',
    '(%)',
    '2022年',
    '营业收入   1,670   1,000   67.0   1,260',
    '扣 除 与 主 营 业 务',
    '无 关 的 业 务 收 入',
    '和 不 具 备 商 业 实',
    '质 的 收 入 后 的 营',
    '业收入',
    '利润总额   -180   -250   不适用   300',
    '归 属 于 上 市 公 司',
    '股东的净利润   120   125   -4   130',
    '经 营 活 动 产 生 的',
    '现金流量净额   600   500   20   460',
  ].join('\n');
  check(
    source(table),
    [
      '2022年营业收入为1260元',
      '2024年营业收入同比增长67%',
      '2024年利润总额为-180元',
      '2023年归母净利润为125元',
      '2024年经营现金流同比增长20%',
    ],
    [
      '2022年营业收入为67元',
      '2023年营收同比增长67%',
      '2023年经营现金流为460元',
      '2024年净利润为-180元',
      '2024年营业收入同比增长20%',
    ],
  );
  for (const bad of [
    table.replace('同期增减', '同期余额'),
    table.replace('2022年', '2024年'),
    table.replace('本期比上年', '本期比上年末'),
  ])
    assert.deepEqual(financialCells(source(bad)), []);
});

test('a paired annual summary keeps three cash flows on one row and matches years in the stated order', () => {
  const table = [
    '甲公司2025 年年度报告摘要',
    '单位：千元   币种：人民币',
    '2025年末   2024年末   本期末比上年同',
    '期末增减（%）   2023年末',
    '总资产   367,718,196   353,415,296   4.0   338,463,197',
    '归属于上市公司股东的净资产   150,823,788   148,190,613   1.8   142,475,834',
    '2025年   2024年   本期比上年同期',
    '增减(%)   2023年',
    '营业收入   67,323,192   57,795,570   16.5   45,250,425',
    '归属于上市公司股东的扣除非经',
    '常性损益的净利润',
    '4,124,287   2,645,419   55.9   3,269,518',
    '经营活动产生的现金流量净额   20,080,979   22,658,629   -11.4   23,047,761',
  ].join('\n');
  const sample = (text) => ({
    content: page + '\n' + text,
    metadata: { evidenceType: 'excerpt', title: '甲公司2025年年度报告摘要' },
  });
  const series =
    '按年报摘要同表口径，2023年、2024年和2025年的经营现金流净额依次为人民币23,047,761千元、22,658,629千元和20,080,979千元，说明2025年现金承压并非仅与某个季度相比';
  const current = '甲公司2025年经营现金流净额为20,080,979千元';
  check(
    sample(table),
    [
      current,
      series,
      '甲公司2025年经营现金流同比下降11.4%',
      '2025年、2024年及2023年营业收入分别为67,323,192千元、57,795,570千元及45,250,425千元',
    ],
    [
      current.replace('2025', '2024'),
      current.replace('2025年', '2025年上半年'),
      current.replace('经营现金流净额', '营业收入'),
      current.replace('甲公司', '乙公司'),
      series.replace('2024年', '2022年'),
      series.replace('2024年', '2023年'),
      series.replace('2023年、2024年', '2024年、2023年'),
      series.replace('23,047,761', '20,080,979'),
      series.replace('22,658,629', '57,795,570'),
      series.replace('23,047,761', '-23,047,761'),
      series.replace('千元', '万元'),
      series.replace('人民币', '美元'),
      series.replace('经营现金流净额', '营业收入'),
      series.replace('经营现金流净额', '投资现金流净额'),
      series.replace('和20,080,979千元', ''),
      series.replace('和2025年', '和2025年上半年'),
      '甲公司2025年经营现金流同比上升11.4%',
      '甲公司2024年经营现金流同比下降11.4%',
    ],
  );
  for (const raw of [
    table.replace('单位：千元', '单位：万元'),
    table.replace('币种：人民币', '币种：美元'),
    table.replace('2025 年年度报告', '2024 年年度报告'),
    table.replace('2023年末', '2022年末'),
    table.replace('期末增减（%）', '期末变化（%）'),
    table.replace('增减(%)', '增减'),
    table.replace('本期比上年同期', '本期比上年'),
    table.replace('2025年   2024年', '2024年   2025年'),
    table.replace('   -11.4', ''),
    table.replace('2025年   2024年', '[PDF 第 7 页]\n2025年   2024年'),
    table.replace('2025年   2024年', '其他统计\n2025年   2024年'),
  ])
    check(sample(raw), [], [series]);
  for (const patch of [
    { unverified: true },
    { method: 'vision' },
    { method: 'ocr' },
  ]) {
    const src = sample(table);
    check({ ...src, metadata: { ...src.metadata, ...patch } }, [], [series]);
  }
  const audit = createNumberAudit([sample(table)], '年度经营情况', true);
  assert.ok(audit(series + ' [1]（PDF 第 5 页）。').length);
});

test('quarterly cash flows retain their metric after a wrapped adjusted-income row', () => {
  const src = filing(
    '单位：元 币种：人民币',
    '第一季度',
    '（1-3 月份）',
    '第二季度',
    '（4-6 月份）',
    '第三季度',
    '（7-9 月份）',
    '第四季度',
    '（10-12 月份）',
    '归属于上市公司股东',
    '的扣除非经常性损益',
    '后的净利润',
    '10   12   18   60',
    '经营活动产生的现金',
    '流量净额   111   114   117   120',
  );
  check(
    src,
    ['2024年第四季度经营现金流为120元', '第一季度扣非归母净利润为10元'],
    [
      '2023年第四季度经营现金流为120元',
      '2024年第一季度经营现金流为120元',
      '第四季度经营现金流为60元',
      '第四季度归母净利润为60元',
    ],
  );
});

test('production tables retain the original scale on all six observations', () => {
  const src = source(
    title,
    '主要产品 单位 生产量 销售量 库存量',
    '生产量比上年增减(%) 销售量比上年增减(%) 库存量比上年增减(%)',
    '器件甲 百万颗 12 11 3 15.2 17.3 28.1',
    '器件乙 百万颗 29 28 4 25.1 21.3 16.4',
  );
  assert.equal(financialCells(src).length, 12);
  check(
    src,
    [
      '器件甲销量同比增长17.3%',
      '器件乙库存量同比增长16.4%',
      '器件乙销量为28百万颗',
    ],
    [
      '器件甲销量同比增长21.3%',
      '器件乙销量同比增长16.4%',
      '器件乙库存量为28百万颗',
      '器件乙销量为28万颗',
    ],
  );
});
