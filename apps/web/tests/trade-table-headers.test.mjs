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

test('RMB value growth keeps the bulletin currency, commodity, year and flow without a value column', () => {
  const rates = [
    '| 2025年集成电路贸易方向 | 数量（亿个） | 数量同比（%） | 人民币金额同比（%） | 依据 |',
    '|---|---:|---:|---:|---|',
    '| 出口 | 3495 | +17.4% | +27.4% | [1] |',
    '| 进口 | 5917 | +7.8% | +10.7% | [1] |',
  ].join('\n');
  assert.deepEqual(audit(rates), []);
  assert.deepEqual(audit(rates.replace('+27.4%', '27.4')), []);
  assert.deepEqual(
    audit(rates.replace('人民币金额同比', '人民币金额比上年增长')),
    [],
  );
  for (const [from, to] of [
    ['+27.4%', '+17.4%'],
    ['+10.7%', '+27.4%'],
    ['+10.7%', '-10.7%'],
    ['出口', '进口'],
    ['集成电路', '集成电路制造设备'],
    ['2025年', '2024年'],
    ['2025年', '2025年1—11月'],
    ['人民币金额', '美元金额'],
    ['人民币金额', '人民币数量'],
    ['人民币金额同比（%）', '人民币金额（%）'],
    ['人民币金额同比（%）', '人民币金额同比（亿元）'],
    ['人民币金额同比（%）', '人民币金额同比（个百分点）'],
    ['[1]', ''],
  ])
    assert.ok(audit(rates.replace(from, to)).length, from + ' → ' + to);
  const unrelated = createNumberAudit(
    [
      {
        content: '2025年全年集成电路出口金额14442亿美元，同比增长27.4%。',
        metadata: { evidenceType: 'excerpt', url: 'https://example.org/usd' },
      },
    ],
    '集成电路贸易',
    true,
  );
  const onlyRate =
    '| 2025年集成电路贸易方向 | 人民币金额同比（%） | 依据 |\n|---|---|---|\n| 出口 | +27.4% | [1] |';
  assert.deepEqual(audit(onlyRate), []);
  assert.deepEqual(unrelated(onlyRate), ['+27.4%']);
});

test('a disputed monthly rate cannot borrow the previous sentence’s trade direction', () => {
  const check = createNumberAudit(
    [
      '11月单月出口数量278.6亿个，同比仅升2.4%，而平均出口单价同比上升约96.5%。',
      '其中11月集成电路出口279亿个，同比增长2.3%，出口金额27542945万元，同比增长110.6%。',
    ].map((text, i) => ({
      content: text,
      metadata: { evidenceType: 'excerpt', url: 'https://example.org/' + i },
    })),
    '集成电路贸易',
    true,
  );
  const previous = '2026年11月集成电路出口数量同比增长2.3% [2]。';
  const explicit = '较早转述称11月集成电路出口数量同比增长2.4% [1]。';
  assert.deepEqual(check(previous + explicit), []);
  for (const line of [
    '较早转述给出的同月数量增幅是2.4% [1][2]。',
    explicit.replace('出口数量', '出口金额'),
    explicit.replace('出口', '进口'),
    explicit.replace('11月', '10月'),
    explicit.replace('[1]', '[2]'),
  ])
    assert.deepEqual(check(previous + line), ['2.4%']);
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

test('a prose bulletin attribution binds the printed table number and complete product to both figures', () => {
  const line =
    '国家统计局公报表11显示，2025年中国集成电路出口数量为3495亿个，比上年增长17.4% [1]。';
  assert.deepEqual(audit(line), []);
  assert.deepEqual(
    audit(
      '据统计公报表12，2025年我国集成电路进口金额为30355亿元，比上年增长10.7% [1]。',
    ),
    [],
  );
  for (const bad of [
    line.replace('表11', '表12'),
    line.replace('集成电路', '汽车'),
    line.replace('集成电路', '集成电路制造设备'),
    line.replace('集成电路', '其他集成电路'),
    line.replace('出口', '进口'),
    line.replace('2025年', '2024年'),
    line.replace('[1]', ''),
  ])
    assert.equal(audit(bad).length, 2, bad);
});
