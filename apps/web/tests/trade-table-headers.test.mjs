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

test('a cited trade heading supplies the year and commodity but never evidence for a cell', () => {
  const separate = `| 2025年集成电路贸易 [1] | 数量（亿个） | 数量比上年增长 | 金额（亿元） | 金额比上年增长 |
|---|---:|---:|---:|---:|
| 出口 | 3495 [1] | 17.4% [1] | 14442 [1] | 27.4% [1] |
| 进口 | 5917 [1] | 7.8% [1] | 30355 [1] | 10.7% [1] |`;
  const check = createNumberAudit(
    [content, content.split('\n\n')[1]].map((text) => ({
      content: text,
      metadata: { evidenceType: 'excerpt', url: 'https://example.gov.cn' },
    })),
    '研究产业趋势',
    true,
  );
  assert.deepEqual(check(separate), []);
  assert.deepEqual(check(table.replace('贸易流向', '贸易')), []);
  for (const [from, to] of [
    ['2025年', '2024年'],
    ['2025年', '2025年1—11月'],
    ['集成电路', '汽车'],
  ])
    assert.equal(check(separate.replace(from, to)).length, 8);
  assert.equal(check(separate.replace('出口', '进口')).length, 4);
  for (const [from, to, expected] of [
    ['17.4% [1]', '17.4% [2]', '17.4%'],
    ['27.4% [1]', '27.4%', '27.4%'],
    ['3495 [1]', '3495 [2]', '3495亿个'],
    ['17.4%', '27.4%', '27.4%'],
    ['10.7%', '7.8%', '7.8%'],
    ['7.8%', '17.4%', '17.4%'],
    ['17.4%', '-17.4%', '-17.4%'],
  ])
    assert.deepEqual(check(separate.replace(from, to)), [expected]);
  assert.deepEqual(check(separate.replace('亿个', '亿块')), [
    '3495亿块',
    '5917亿块',
  ]);
  const headerOnly = separate.replaceAll(/(?<=[\d%]) \[1\]/g, '');
  assert.equal(check(headerOnly).length, 8);
});

test('annual levels and changes printed in one trade cell keep its own year, metric and citation', () => {
  const compare = `| 集成电路贸易 | 2024年数量（亿个）及同比 | 2024年金额（亿元）及同比 | 2025年数量（亿个）及同比 | 2025年金额（亿元）及同比 |
|---|---:|---:|---:|---:|
| 进口 | 5492（+14.6%）[2] | 27445（+11.7%）[2] | 5917（+7.8%）[1] | 30355（+10.7%）[1] |`;
  const prior = content
    .split('\n\n')[1]
    .replace('2025年', '2024年')
    .replace('5917 | 7.8 | 30355 | 10.7', '5492 | 14.6 | 27445 | 11.7');
  const check = createNumberAudit(
    [content, prior].map((text) => ({
      content: text,
      metadata: { evidenceType: 'excerpt', url: 'https://example.gov.cn' },
    })),
    '集成电路贸易',
    true,
  );
  assert.deepEqual(check(compare), []);
  assert.deepEqual(check(compare.replace('集成电路', '中国集成电路')), []);
  for (const name of ['集成电路制造设备', '集成电路零部件', '其他集成电路'])
    assert.equal(check(compare.replace('集成电路', name)).length, 8);
  for (const form of [
    '**5492**（+14.6%）',
    '5492（ 同比 +14.6% ）',
    '5492（ +14.6%）',
    '5492',
  ]) {
    const formatted = compare.replace('5492（+14.6%）', form);
    assert.deepEqual(check(formatted), []);
    assert.ok(check(formatted.replace('5492', '9999')).length, form);
  }
  for (const [from, to] of [
    ['亿个', '亿枚'],
    ['5492', '9999万'],
    ['5492', '9999，88'],
    ['2024年', '2025年'],
    ['进口', '出口'],
    ['数量', '金额'],
    ['亿个', '亿块'],
    ['14.6%', '11.7%'],
    ['+7.8%', '-7.8%'],
    ['[2]', '[1]'],
    ['[2]', ''],
    ['集成电路', '汽车'],
  ])
    assert.ok(check(compare.replace(from, to)).length, from + ' → ' + to);
});
