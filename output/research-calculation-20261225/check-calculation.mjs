// 只读诊断。用 Node 24 运行，无需联网、密钥或模型。
// A、B 直接调用工作区模块。C、D 为独立复算，不能视为产品自动生成的分析。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { calculateForecast } from '../../apps/web/src/lib/agents/search/forecast.ts';
import { createNumberAudit } from '../../apps/web/src/lib/agents/search/reportAudit.ts';
import { annualUnitPanel } from '../../apps/web/src/lib/agents/search/reportAnnualUnits.ts';

const fromWeb = createRequire(
  new URL('../../apps/web/package.json', import.meta.url),
);
const { bignumber: dec, evaluate } = fromWeb('mathjs');
const rate = (current, prior) => current.div(prior).minus(1).times(100);
const excerpt = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});

console.log('A　预测入口｜合成材料，假设年销量 +20%、单价 −10%，连续两年');
const proposal = {
  scope: '中国工业机器人市场销售额',
  baseYear: 2024,
  endYear: 2026,
  baseValue: 100,
  unit: '亿元',
  sourceIndex: 1,
  method: 'volume_price',
  scenarios: [0, 20, 30].map((growthPct, i) => ({
    growthPct,
    priceGrowthPct: -10,
    rationale: ['客户推迟采购', '存量客户增购', '渠道扩张加速'][i],
  })),
};
const probes = [
  ['同口径', '2024年中国工业机器人市场销售额为100亿元。'],
  ['错地区', '2024年日本工业机器人市场销售额为100亿元。'],
  ['错行业', '2024年中国乘用车市场销售额为100亿元。'],
  ['错指标', '2024年中国工业机器人意向订单额为100亿元。'],
  ['错主体', '2024年甲厂工业机器人业务收入为100亿元。'],
  ['错期间', '2024年第三季度中国工业机器人市场销售额为100亿元。'],
  ['非实绩', '2024年中国工业机器人市场销售额预计为100亿元。'],
  ['错单位', '2024年中国工业机器人市场销售额为100万元。'],
  ['错金额', '2024年中国工业机器人市场销售额为99亿元。'],
  ['单位在表头', '2024年中国工业机器人市场销售额（单位：亿元） | 100'],
];
for (const [label, quote] of probes) {
  let reason;
  const output = calculateForecast(
    { ...proposal, quote },
    [excerpt('[PDF 第 9 页]\n' + quote)],
    2026,
    (issue) => {
      reason = issue;
    },
  );
  // 只固定正确基准，避免将已知缺口固化为必须通过的行为。
  if (label === '同口径') {
    assert.deepEqual(output?.scenarios[1].values, [100, 108, 116.64]);
    assert.equal(output.basePage, 9);
    assert.deepEqual(output.chart.series[1].data, output.scenarios[1].values);
  }
  console.log(label, quote, output ? output.scenarios[1].values : reason);
}

console.log('\nB　正文严格数字核验｜合成材料，未接入专门推导结果');
const audit = createNumberAudit(
  [excerpt('2024年甲公司营业收入为100万元，2025年甲公司营业收入为130万元。')],
  '',
  true,
);
assert.equal(rate(dec('130'), dec('100')).toFixed(0), '30');
for (const sentence of [
  '2024年甲公司营业收入为100万元，2025年甲公司营业收入为130万元[1]。',
  '按两年数据计算，甲公司营业收入增长30%[1]。',
  '按两年数据计算，甲公司营业收入增长31%[1]。',
]) {
  const issues = audit(sentence);
  console.log(sentence, '待核数字', issues);
}

console.log('\nB2　已有单表量价分解｜合成数据，同种产品、两个可比期间');
const annual = [
  '示例装备股份有限公司2025年年度报告',
  '项目 | 单位 | 2025年 | 2024年',
  '风机销量 | 万台 | 120 | 100',
  '风机销售收入 | 亿元 | 108 | 100',
].join('\n');
const annualResults = annualUnitPanel(annual);
assert.equal(annualResults.length, 1);
console.log(annualResults[0].text('（示例）'));
const halfYear = annual
  .replace('年度报告', '半年度报告')
  .replace('2025年 | 2024年', '2025年上半年 | 2024年上半年');
console.log(
  '将同一表改为两期上半年，该年报函数返回的结果数',
  annualUnitPanel(halfYear).length,
);

console.log('\nC　独立精度对照｜固定表达式，极端大额小差值');
console.log('默认表达式', evaluate('999999999999999.99 - 999999999999999.98'));
const difference = dec('999999999999999.99').minus('999999999999999.98');
assert.equal(difference.toFixed(2), '0.01');
console.log('从字符串构造十进制', difference.toFixed(2));

console.log('\nD　圆通速递｜独立复算，未经过自动取数或报告生成');
// 从以下两份报告手工录入。件量见各第14页，国内时效及国际快递收入见各第21页。
// https://static.cninfo.com.cn/finalpage/2025-08-28/1224593767.PDF
// https://static.cninfo.com.cn/finalpage/2026-08-20/1225483041.PDF
// 成本取 2026 年半年报第 22 页同表两列。第 23–24 页给出单票对照及产品定义。
// 金额为万元，数量为亿件。成本依次为揽收及派送、运输、中心操作、面单、国际快递及包裹。
const inputs = [
  {
    period: '2025上半年',
    volume: '148.63',
    revenue: ['3226928.82', '29960.64'],
    costs: ['1994324.87', '554573.51', '402846.50', '20814.02', '28892.73'],
  },
  {
    period: '2026上半年',
    volume: '162.78',
    revenue: ['3489371.63', '40437.25'],
    costs: ['2012028.00', '592756.83', '425888.73', '19874.92', '39748.18'],
  },
];
const sum = (numbers) => numbers.reduce((s, v) => s.plus(v), dec(0));
function perShipment({ period, volume, revenue, costs }) {
  const divisor = dec(volume).times(10000);
  const sales = sum(revenue).div(divisor);
  const cost = sum(costs).div(divisor);
  const gross = sales.minus(cost);
  const pickupDelivery = dec(costs[0]).div(divisor);
  console.log(
    period,
    '单票收入 / 成本 / 毛利 / 揽派成本（元）',
    [sales, cost, gross, pickupDelivery].map((n) => n.toFixed(6)).join(' / '),
  );
  return { sales, cost, gross, pickupDelivery };
}
const [old, now] = inputs.map(perShipment);
const savings = old.cost.minus(now.cost);
const pickupSavings = old.pickupDelivery.minus(now.pickupDelivery);
const grossDelta = now.gross.minus(old.gross);
const heldConstant = now.gross.minus(pickupSavings);
const costShare = pickupSavings.div(savings).times(100);
const growth = rate(now.gross, old.gross);
const shownGrowth = rate(dec('0.27'), dec('0.17'));
assert.equal(
  now.sales.minus(old.sales).plus(savings).toFixed(10),
  grossDelta.toFixed(10),
);
assert.equal(sum(inputs[1].costs).toFixed(2), '3090296.66');
// 2026 年上半年分产品表第 21 页与分项表第 22 页分别取整。
const productTable = sum(['3050548.47', '39748.18']);
const roundingGap = sum(inputs[1].costs).minus(productTable);
assert.equal(roundingGap.toFixed(2), '0.01');
console.log('本期五项成本合计与两项产品成本合计之差（万元）', roundingGap.toFixed(2));
assert.equal(rate(now.sales, old.sales).toFixed(2), '-1.04');
assert.equal(rate(now.cost, old.cost).toFixed(2), '-5.99');
assert.equal(rate(now.pickupDelivery, old.pickupDelivery).toFixed(2), '-7.88');
assert.equal(growth.toFixed(2), '57.11');
assert.equal(shownGrowth.toFixed(2), '58.82');
assert.equal(costShare.toFixed(2), '87.44');
assert(heldConstant.lt(old.gross));
console.log('用已舍入的毛利复算同比', shownGrowth.toFixed(2) + '%');
console.log('用总额和件量复算同比', growth.toFixed(2) + '%');
console.log(
  '单票收入变化 / 成本节省 / 毛利增量（元）',
  [now.sales.minus(old.sales), savings, grossDelta]
    .map((n) => n.toFixed(6))
    .join(' / '),
);
console.log(
  '单票揽派成本节省（元）',
  pickupSavings.toFixed(6),
  '占净降本',
  costShare.toFixed(2) + '%',
);
console.log(
  '仅将本期单票揽派成本替换为上年同期值，单票毛利（元）',
  heldConstant.toFixed(6),
  '同比',
  rate(heldConstant, old.gross).toFixed(2) + '%',
);
console.log(
  '基准对照与独立复算通过。A、B 的负例仅记录当前行为，需对照方案解读。',
);
