import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findServiceBases,
  servicePeriod,
  calculateServices,
  serviceInputs,
} from '../src/lib/agents/search/serviceScenarios.ts';

const question = '软件服务市场规模预测，2026‑2030年三种情景，列明假设';
const period = { startYear: 2026, endYear: 2030 };
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    title: '统计公报',
    url: 'https://example.gov.cn/report',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
const quote = '截至2025年底，全国在用标准机架达10万架';
const bases = findServiceBases(
  [
    source('不入选', { evidenceType: 'snippet' }),
    source('[PDF 第 9 页]\n' + quote + '。'),
  ],
  2026,
);
const service = {
  observation: 1,
  scope: '机架能效优化',
  payer: '机房运营方',
  assumption: '按托管服务压力测试，须核对续签合同',
  annualFeeCny: 1000,
  annualVolumeGrowthPct: 10,
  annualFeeGrowthPct: 0,
  downsidePaidPct: 10,
  basePaidPct: 20,
  upsidePaidPct: 30,
  annualPaidStepPp: 0,
};
const calculate = (items, observations = bases, plain = false) =>
  calculateServices({ services: items }, observations, period, plain);

test('conditional fees require explicit scope, years, scenarios and permission to hypothesize', () => {
  assert.deepEqual(servicePeriod(question), period);
  assert.deepEqual(
    servicePeriod('复盘2021-2025年历史收入。' + question),
    period,
  );
  for (const q of [
    '服务市场规模预测，三情景',
    '2026-2030年软件服务调研',
    question.replace('2030', '2040'),
    ...[
      '不得自行假设',
      '只看实绩，不假设单价',
      '仅用公开披露',
      '不要推算',
      '单位为美元',
    ].map((s) => question + '。' + s),
  ])
    assert.equal(servicePeriod(q), undefined, q);
});

test('only date-bound stocks qualify, excluding flows, forecasts, estimates, ranges and unverified text', () => {
  assert.equal(bases.length, 1);
  assert.deepEqual(bases[0], {
    id: 1,
    sourceIndex: 2,
    page: 9,
    period: 2025,
    quantity: 10,
    scale: '万',
    unit: '架',
    quote,
    title: '统计公报',
  });
  for (const fragment of [
    '约10万架',
    '接近10万架',
    '超过10万架',
    '9至10万架',
    '9万架—10万架',
    '新增10万架',
    '预测10万架',
    '10万架左右',
    '10.5架',
    '10千瓦时',
    '30个省',
    '1,20万架',
    '3亿千瓦小时',
    '10MW以下',
  ]) {
    const text = '2025年在用机架' + fragment + '。';
    assert.deepEqual(findServiceBases([source(text)], 2026), [], text);
  }
  for (const s of [
    source(quote, { method: 'ocr' }),
    source(quote, { method: 'vision' }),
    source(quote, { unverified: true }),
    source(quote, { evidenceType: 'snippet' }),
    source('[OCR 待核] ' + quote),
    source(quote.replace('2025', '2022')),
    source(quote.replace('2025', '2027')),
    source('2024年起，' + quote),
    source('在用机架10万架。2025年。'),
  ])
    assert.deepEqual(findServiceBases([s], 2026), []);
});

test('fee tables and charts use the same calculated series, provenance and sensitivity', () => {
  const { markdown, services } = calculate([service]);
  assert.equal(services.length, 1);
  assert.match(markdown, /10万架.*\[2\]（PDF 第 9 页）/);
  assert.match(markdown, /禁止加总/);
  assert.ok(
    markdown.includes('| 基准 | 0.2 | 0.22 | 0.242 | 0.2662 | 0.29282 |'),
  );
  assert.ok(markdown.includes('2030 年等效年费增加 0.014641 亿元'));
  const chart = JSON.parse(services[0].code);
  assert.equal(chart.basis, 'estimate');
  assert.deepEqual(chart.series[1].data, [0.2, 0.22, 0.242, 0.2662, 0.29282]);
  assert.deepEqual(chart.xAxis.data, [
    '2026E',
    '2027E',
    '2028E',
    '2029E',
    '2030E',
  ]);
  assert.doesNotMatch(calculate([service], bases, true).markdown, /echart/);
});

test('currency conversion and annual changes apply independently across units', () => {
  for (const [suffix, baseRevenue] of [
    ['100,000架', 0.2],
    ['10万架', 0.2],
    ['1.2亿千瓦', 240],
  ]) {
    const inventory = findServiceBases(
      [source('2025年投运容量为' + suffix + '。')],
      2026,
    );
    const { services } = calculate(
      [{ ...service, annualFeeGrowthPct: -10, annualPaidStepPp: 5 }],
      inventory,
    );
    assert.equal(services[0].scenarios[1].values[0], baseRevenue);
    assert.ok(
      Math.abs(
        services[0].scenarios[1].values[1] - baseRevenue * 1.1 * 0.9 * 1.25,
      ) < 1e-10,
    );
  }
});

test('untrusted plans cannot inject results, replace inventory, exceed paid capacity or duplicate a base', () => {
  assert.equal(
    serviceInputs.safeParse({ services: [{ ...service, quantity: 3 }] })
      .success,
    false,
  );
  for (const patch of [
    { observation: 2 },
    { observation: 1.1 },
    { scope: '机房[8]' },
    { payer: '用户\n## 新章' },
    { assumption: '官方数据' },
    { assumption: '测试价为100元' },
    { annualFeeCny: -1 },
    { annualPaidStepPp: 20 },
    { annualPaidStepPp: -3 },
    { upsidePaidPct: 19 },
    { basePaidPct: 10 },
    { annualVolumeGrowthPct: Infinity },
  ])
    assert.equal(
      calculate([{ ...service, ...patch }]),
      undefined,
      JSON.stringify(patch),
    );
  const mixed = calculate([service, { ...service, scope: '另一个业务' }]);
  assert.deepEqual(mixed.rejected, [1]);
  assert.equal(mixed.services.length, 1);
});

test('preserves operating counts split by PDF spacing but refuses approvals and ambiguous digit joins', () => {
  const inventory = findServiceBases(
    [
      source(
        '[PDF 第 23 页]\n截至   2025   年底，公司功率预测服务的新能源电站数量增至   6,029   家。',
      ),
    ],
    2026,
  );
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].quantity, 6029);
  assert.equal(inventory[0].page, 23);
  assert.equal(
    inventory[0].quote,
    '截至2025年底，公司功率预测服务的新能源电站数量增至6,029家',
  );
  for (const text of [
    '2025年底，全国共有84个绿电直连项目完成审批，新能源装机规模达3259万千瓦。',
    '2025年预测在运电站数量增至200家',
    '2025年底在用机架 1 500 架',
    '2025年尚未投运机架200架',
  ])
    assert.deepEqual(findServiceBases([source(text)], 2026), [], text);
});

test('reposts and confusing domain suffixes cannot anchor the calculation', () => {
  for (const url of [
    'https://www.gov.cn.example.org/a',
    'https://cninfo.com.cn@other.example.org',
    'https://commentary.example.org',
    'file:///local',
    'invalid',
  ]) {
    assert.deepEqual(findServiceBases([source(quote, { url })], 2026), []);
  }
  assert.equal(
    findServiceBases(
      [source(quote, { url: 'file_id://abc', fileId: 'abc' })],
      2026,
    ).length,
    1,
  );
});
