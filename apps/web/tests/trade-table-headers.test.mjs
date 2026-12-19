import assert from 'node:assert/strict';
import test from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const content = `[网页 第 212 段]
表11 2025年主要商品出口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 222 段]
集成电路 | 亿个 | 3495 | 17.4 | 14442 | 27.4

[网页 第 228 段]
表12 2025年主要商品进口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 241 段]
集成电路 | 亿个 | 5917 | 7.8 | 30355 | 10.7`;
const audit = createNumberAudit(
  [
    {
      content,
      metadata: {
        evidenceType: 'excerpt',
        url: 'https://example.gov.cn/bulletin',
      },
    },
  ],
  '集成电路贸易',
  true,
);

const signed = `| 集成电路贸易流向 | 数量（亿个） | 数量同比 | 金额（亿元） | 金额同比 |
|---|---:|---:|---:|---:|
| 出口（表11） | 3495 | +17.4% | 14442 | +27.4% [1] |
| 进口（表12） | 5917 | +7.8% | 30355 | +10.7% [1] |`;

const table = `| 2025年集成电路贸易流向 | 数量（亿个） | 数量同比增长（%） | 金额（亿元） | 金额同比增长（%） | 来源 |
|---|---:|---:|---:|---:|---|
| 出口（表11） | 3495 | 17.4 | 14442 | 27.4 | [1] |
| 进口（表12） | 5917 | 7.8 | 30355 | 10.7 | [1] |`;

test('separate trade growth cells inherit the printed quantity or value heading', () => {
  assert.deepEqual(audit(signed), []);
  assert.deepEqual(audit(table), []);
  assert.deepEqual(audit(table.replace('17.4', '27.4')), ['27.4%']);
  assert.deepEqual(audit(signed.replace('10.7', '7.8')), ['+7.8%']);
});

test('a shared citation does not permit swapping rates, flow, product, period or source table', () => {
  for (const [from, to] of [
    ['17.4', '7.8'],
    ['27.4', '10.7'],
    ['7.8', '10.7'],
    ['10.7', '27.4'],
    ['17.4', '-17.4'],
    ['数量同比', '金额同比'],
    ['金额同比', '同比'],
    ['出口', '进口'],
    ['表11', '表12'],
    ['集成电路', '汽车'],
    ['2025年', '2024年'],
    ['2025年', '2025年1—11月'],
    ['亿个', '亿块'],
    ['[1]', ''],
  ])
    assert.ok(audit(table.replace(from, to)).length, from + ' → ' + to);
});
