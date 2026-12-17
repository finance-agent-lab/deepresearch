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
