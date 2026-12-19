import assert from 'node:assert/strict';
import test from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

function bulletin(year, output, exports, imports) {
  const trade = (table, direction, row) =>
    `[网页 第 ${table} 段]
表${table} ${year}年主要商品${direction}数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 ${table + 10} 段]
集成电路 | 亿个 | ${row}`;
  return {
    metadata: {
      url: 'https://example.gov.cn/' + year,
      evidenceType: 'excerpt',
    },
    content: `[网页 第 1 段]
表3 ${year}年规模以上工业主要产品产量及其增长速度
产品名称 | 单位 | 产量 | 比上年增长（%）
同表 [网页 第 8 段]
集成电路 | 亿块 | ${output}

${trade(11, '出口', exports)}

${trade(12, '进口', imports)}`,
  };
}
const audit = createNumberAudit(
  [
    bulletin(
      2024,
      '4514.2 | 22.2',
      '2981 | 11.6 | 11352 | 18.7',
      '5492 | 14.6 | 27445 | 11.7',
    ),
    bulletin(
      2025,
      '4842.8 | 10.9',
      '3495 | 17.4 | 14442 | 27.4',
      '5917 | 7.8 | 30355 | 10.7',
    ),
  ],
  '集成电路贸易',
  true,
);

const shared = `| 期间 | 规上集成电路产量（亿块） | 进口数量（亿个） | 进口金额（亿元人民币） | 出口数量（亿个） | 出口金额（亿元人民币） | 来源 |
|---|---:|---:|---:|---:|---:|---|
| 2024年 | 4514.2 | 5492 | 27445 | 2981 | 11352 | [1] |
| 2025年 | 4842.8 | 5917 | 30355 | 3495 | 14442 | [2] |`;
const separate = `| 年度 | 规上集成电路产量 | 集成电路进口数量 | 集成电路进口金额 | 集成电路出口数量 | 集成电路出口金额 |
|---|---:|---:|---:|---:|---:|
| 2024年 [1] | 4514.2亿块 [1] | 5492亿个 [1] | 27445亿元人民币 [1] | 2981亿个 [1] | 11352亿元人民币 [1] |
| 2025年 [2] | 4842.8亿块 [2] | 5917亿个 [2] | 30355亿元人民币 [2] | 3495亿个 [2] | 14442亿元人民币 [2] |`;

test('annual trade columns bind each quantity and yuan amount to its own direction', () => {
  for (const text of [shared, separate]) {
    assert.deepEqual(audit(text), []);
    for (const [from, to, unit] of [
      ['5492', '2981', '亿个'],
      ['3495', '5917', '亿个'],
      ['27445', '11352', '亿元'],
      ['14442', '30355', '亿元'],
      ['14442', '14441', '亿元'],
    ])
      assert.deepEqual(audit(text.replace(from, to)), [to + unit]);
    assert.deepEqual(audit(text.replace('进口金额', '出口金额')), [
      '27445亿元',
      '30355亿元',
    ]);
  }
});

test('the row year and the precise citation and unit still constrain each value', () => {
  assert.deepEqual(audit(separate.replace('5917亿个 [2]', '5917亿个 [1]')), [
    '5917亿个',
  ]);
  assert.deepEqual(audit(separate.replace('2981亿个 [1]', '2981亿个')), [
    '2981亿个',
  ]);
  assert.deepEqual(audit(shared.replace('进口金额', '进出口金额')), [
    '27445亿元',
    '30355亿元',
  ]);
  for (const text of [
    shared.replace('2025年', '2024年'),
    shared.replace('[1]', '[2]'),
    shared.replace('亿元人民币', '万元人民币'),
    shared.replace('亿元人民币', '亿美元'),
    shared.replace('亿个', '亿块'),
  ])
    assert.ok(audit(text).length, text);
});
