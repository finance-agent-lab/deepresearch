import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

const query = '样本科技股份有限公司 2024年 年度报告全文';
const page = (number, body) => '[PDF 第 ' + number + ' 页]\n' + body;
const filler = '一般说明'.repeat(122);
const headers = Array.from({ length: 12 }, (_, index) =>
  page(index + 1, query + '\n' + filler),
).join('\n');

test('annual excerpts retain a dated service count alongside intact financial tables', () => {
  const count = '截至   2024   年底，公司服务的站点数\n量增至   7,382   家。';
  const tables = [
    '主要会计数据和财务指标\n2024 年   2023 年\n营业收入（元） 8,900.50  8,000.00\n净利润（元） 691.10  610.00',
    '主营业务分产品\n单位：万元\n产品   营业收入   毛利率\n系统服务   452.33   31.55%',
    '单位：元\n项目   2024 年   2023 年\n经营活动产生的现金流量净额   891.22   695.54',
    '单位：元\n2024 年   2023 年\n研发投入金额（元）   238.80   201.10',
  ];
  const full = [
    headers,
    page(21, count + '\n' + filler),
    page(22, count + '\n' + filler),
    ...tables.map((table, index) =>
      page(index + 31, filler + '\n' + table + '\n' + filler),
    ),
  ].join('\n');
  const excerpt = selectExcerpt(full, query, 4000);
  assert.ok(excerpt.length <= 4000);
  assert.ok(excerpt.includes(page(21, count)));
  assert.equal(excerpt.split(count).length - 1, 1);
  for (const [index, table] of tables.entries()) {
    assert.ok(excerpt.includes(page(index + 31, table)), table);
  }
});

test('the count may use a different industry, period, unit or integer format', () => {
  for (const count of [
    '截至 2024 年 12 月 31 日，本集团已开设门店 328 家。',
    '报告期末，公司光伏装机规模为 12.5 GW。',
    '截至报告期末，公司服务 6840 名客户。',
    '截至 2024 年末，支付平台日活用户近 820 万。',
  ]) {
    const source = page(20, count);
    const excerpt = selectExcerpt(headers + '\n' + source, query, 540);
    assert.equal(excerpt, source, count);
  }
});

test('no promotion for forecasts, sector totals, undated or unverified counts', () => {
  const distractions = [
    '截至 2024 年底，全国充电平台用户达到 800 万人。',
    '截至 2024 年底，公司规划装机规模约 80 GW。',
    '公司服务 5,640 名客户。',
    '截至报告期末，公司设备采购金额为 540 万元。',
    '截至报告期末，公司客户持股共 120 万股。',
    '截至报告期末，公司设备交付周期为 2 个月。',
    '截至 2024 年底，公司平台持续升级。累计服务客户达到 630 家。',
    '[OCR 待核]\n截至 2024 年底，公司服务客户 111 家。',
    '[视觉识别 待核]\n截至 2024 年底，公司服务客户 222 家。',
    '[文字层损坏 待核]\n截至报告期末，公司服务客户 333 家。',
  ];
  const source = page(40, '截至报告期末，公司服务客户 780 家。\n' + filler);
  const full = [
    headers,
    ...distractions.map((text, i) => page(i + 20, text + '\n' + filler)),
    source,
  ].join('\n');
  assert.equal(selectExcerpt(full, query, 600), source);
});
