import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateForecast } from '../src/lib/agents/search/forecast.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';

const quote = '2024 年样本市场销售额为 100 亿元。';
const excerpt = {
  content: '年度统计\n' + quote,
  metadata: { evidenceType: 'excerpt' },
};
const input = {
  sectionIndex: 1,
  scope: '样本市场销售额',
  baseYear: 2024,
  endYear: 2026,
  baseValue: 100,
  unit: '亿元',
  sourceIndex: 1,
  quote,
  method: 'growth',
  scenarios: [-10, 10, 20].map((growthPct, i) => ({
    growthPct,
    priceGrowthPct: null,
    rationale: ['客户推迟采购', '存量客户增购', '渠道扩张加速'][i],
  })),
};
const forecast = (changes = {}, source = excerpt) =>
  calculateForecast({ ...input, ...changes }, [source], 2026, undefined, {
    verified: true,
  });

test('recomputes annual scenarios and terminal sensitivity without factual chart citations', () => {
  const result = forecast();
  assert.equal(result.sourceIndex, 1);
  assert.equal(result.quote, quote);
  assert.deepEqual(
    result.scenarios.map((s) => s.cagrPct),
    [-10, 10, 20],
  );
  assert.deepEqual(result.chart.xAxis.data, ['2024', '2025E', '2026E']);
  assert.deepEqual(
    result.chart.series.map((s) => s.data),
    [
      [100, 90, 81],
      [100, 110, 121],
      [100, 120, 144],
    ],
  );
  assert.deepEqual(result.sensitivity, [
    { driver: 'growthPct', shiftPp: -1, endValue: 118.81 },
    { driver: 'growthPct', shiftPp: 1, endValue: 123.21 },
  ]);
  assert.equal(result.chart.basis, 'estimate');
  assert.equal(result.chart.sourceIndices, undefined);
  assert.ok(parseChart(JSON.stringify(result.chart), []).data);
});

test('volume and price compound multiplicatively and are stressed independently', () => {
  const result = forecast({
    method: 'volume_price',
    scenarios: input.scenarios.map((s, i) => ({
      ...s,
      growthPct: [0, 20, 30][i],
      priceGrowthPct: -10,
    })),
  });
  assert.equal(result.scenarios[1].cagrPct, 8);
  assert.deepEqual(result.scenarios[1].values, [100, 108, 116.64]);
  assert.deepEqual(
    result.sensitivity.map((row) => row.endValue),
    [114.7041, 118.5921, 114.0624, 119.2464],
  );
});

test('accepts grouped amounts, full-width text, uploaded files and explicit dollar units', () => {
  const file = {
    metadata: { evidenceType: 'excerpt', url: 'file_id://annual' },
  };
  const content = '２０２４年样本销售额为１，２３４．５亿元';
  assert.ok(
    forecast({ quote: content, baseValue: 1234.5 }, { ...file, content }),
  );
  const usd = 'In 2024 sales totaled USD 100 million.';
  const source = { ...excerpt, content: usd };
  assert.ok(forecast({ quote: usd, unit: 'USD million' }, source));
});

test('a baseline requires an independent reading of its scope, signed amount and period', async () => {
  const { confirmBase } =
    await import('../src/lib/agents/search/semanticCalculations.ts');
  const client = {
    modelId: 'gpt-4o',
    generateObject: async () => ({
      forecastAllowed: true,
      baseYear: 2024,
      decimal: '100',
    }),
  };
  for (const changes of [{ baseValue: 10 }, { baseYear: 2023 }])
    assert.equal(
      await confirmBase(client, '预测', [excerpt], { ...input, ...changes }),
      false,
    );
  for (const changes of [
    { sectionIndex: 0 },
    { sourceIndex: 2 },
    { quote: '2024 年收入 100 亿元。' },
  ])
    assert.equal(forecast(changes), null);
  assert.equal(calculateForecast(input, [excerpt], 2026), null);
  assert.equal(
    forecast({}, { content: quote, metadata: { evidenceType: 'snippet' } }),
    null,
  );
  assert.equal(calculateForecast(input, [], 2026), null);
  assert.equal(
    calculateForecast(input, [excerpt], 2026, undefined, { verified: false }),
    null,
  );
  assert.equal(calculateForecast(input, [excerpt], 2024), null);
});

test('rejects incomplete or inconsistent assumptions and out-of-bounds output', () => {
  const [low, mid, high] = input.scenarios;
  for (const changes of [
    { method: 'volume_price' },
    { endYear: 2024 },
    { endYear: 2084 },
    { endYear: 2026.5 },
    { scenarios: [low, high] },
    { scenarios: [low, high, mid] },
    { scenarios: [low, mid, mid] },
    { scenarios: [low, { ...mid, rationale: ' ' }, high] },
    { scenarios: [low, { ...mid, rationale: '需求增长[4]' }, high] },
    { scenarios: [{ ...low, growthPct: -100 }, mid, high] },
    { scenarios: [low, mid, { ...high, growthPct: 1e300 }] },
  ])
    assert.equal(forecast(changes), null);
});

test('unverified OCR and damaged PDF layers cannot become the forecast baseline', () => {
  for (const warning of ['[OCR 待核]', '[文字层损坏 待核]']) {
    assert.equal(
      forecast(
        {},
        { ...excerpt, content: '[PDF 第 3 页]\n' + warning + '\n' + quote },
      ),
      null,
    );
  }
});

test('forecast quotes come from a single native passage and retain its physical page', () => {
  const visual = '2024 年样本市场销售额为 888 亿元。';
  const mixed = {
    ...excerpt,
    content: '[PDF 第 5 页]\n' + quote + '\n[视觉识别 待核]\n' + visual,
  };
  assert.equal(forecast({}, mixed).basePage, 5);
  assert.equal(forecast({ quote: visual, baseValue: 888 }, mixed), null);
  assert.equal(
    forecast({}, { ...excerpt, content: '[视觉识别 待核]\n' + quote }),
    null,
  );
  assert.equal(
    forecast(
      {},
      { content: quote, metadata: { ...excerpt.metadata, method: 'vision' } },
    ),
    null,
  );
  const pending = { ...excerpt, content: '[视觉识别 待核]\n' + visual };
  const scenarios = input.scenarios.map((s) => ({
    ...s,
    rationale: '图中增幅[1, 2]',
  }));
  assert.equal(
    calculateForecast({ ...input, scenarios }, [mixed, pending], 2026),
    null,
  );
});

test('a quoted quarter, issuer figures and two different amounts are ambiguous market baselines', () => {
  for (const content of [
    '2024 年第一季度销售额为100亿元。',
    '2024 年本公司实现营业收入100亿元。',
    '2024 年市场销售额100亿元，其中电商10亿元。',
  ])
    assert.equal(
      calculateForecast(
        { ...input, quote: content },
        [{ ...excerpt, content }],
        2026,
        undefined,
        { verified: false },
      ),
      null,
      content,
    );
  assert.equal(
    forecast(
      {},
      {
        content: quote,
        metadata: { evidenceType: 'snippet', fileId: 'not-enough' },
      },
    ),
    null,
  );
  assert.equal(forecast({ scope: '样本市场[99]' }), null);
  assert.equal(
    forecast({
      scenarios: input.scenarios.map((s) => ({
        ...s,
        rationale: '市场销售额999亿元[99]。',
      })),
    }),
    null,
  );
});

test('projection rationale citations must resolve to the actual native page, and the base cannot point at two pages', () => {
  const mixed = {
    ...excerpt,
    content:
      '[PDF 第 1 页]\n' +
      quote +
      '\n[PDF 第 2 页]\n[视觉识别 待核]\n需求疲软。',
  };
  const projected = (locator) =>
    forecast(
      {
        scenarios: input.scenarios.map((s) => ({
          ...s,
          rationale: '假设需求变化[1]' + locator,
        })),
      },
      mixed,
    );
  assert.ok(projected('（第 1 页）'));
  for (const locator of ['', '（第 2 页）', '（第 3 页）', '（第 1、2 页）'])
    assert.equal(projected(locator), null);
  assert.equal(
    forecast(
      {},
      { ...mixed, content: mixed.content + '\n[PDF 第 3 页]\n' + quote },
    ),
    null,
  );
});
