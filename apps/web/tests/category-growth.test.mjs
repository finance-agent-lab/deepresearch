import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { categoryRatePair } from '../src/lib/agents/search/statisticalTables.ts';

const check = (content) =>
  createNumberAudit(
    [
      {
        content,
        metadata: {
          evidenceType: 'excerpt',
          url: 'https://example.org/report',
        },
      },
    ],
    '按类别核对产销数据',
    true,
  );

test('a published total and its subtype keep their own monthly and cumulative growth', () => {
  const audit = check(
    [
      '报告显示，4月，国内市场手机出货量达2573.3万部，同比增长2.8%。其中，5G手机达2473.6万部，同比增长24.4%，占同期手机出货量的96.1%。',
      '1—4月，国内市场手机出货量达8653.8万部，同比下降8.6%。其中，5G手机达8020.3万部，同比下降0.9%，占同期手机出货量的92.7%。',
    ].join('\n'),
  );
  const line =
    '报告显示，2026年4月国内市场手机出货同比增长2.8%，其中5G手机增长24.4%；但1—4月手机总出货同比下降8.6% [1]。';
  assert.deepEqual(audit(line), []);
  assert.deepEqual(audit('4月国内5G手机出货量同比增长24.4% [1]。'), []);
  assert.deepEqual(
    audit('1—4月手机出货量同比下降8.6%，其中5G手机下降0.9% [1]。'),
    [],
  );
  assert.deepEqual(
    audit('4月国内市场手机出货量达2573.3万部，同比增长2.8% [1]。'),
    [],
  );
  for (const bad of [
    line.replace('5G手机增长24.4%', '5G手机增长2.8%'),
    line.replace('出货同比增长2.8%', '出货同比增长24.4%'),
    line.replace('下降8.6%', '下降0.9%'),
    line.replace('5G手机', '4G手机'),
    line.replace('国内市场', '全球'),
    line.replace('出货同比', '销量同比'),
    line.replace('1—4月', '4月'),
    line.replace('2026年4月', '2026年1—4月'),
    line.replace('[1]', ''),
  ])
    assert.ok(audit(bad).length, bad);
});

test('explicit shared quantity, period and metric labels apply across products without guessing aliases', () => {
  const total = '2025年6月,全国汽车销量为210万辆,同比增加3.2%。';
  const part = '其中,新能源汽车销量为95万辆,同比增加12.5%。';
  const audit = check(total + part);
  const line =
    '2025年6月全国汽车销量同比增长3.2%，其中新能源汽车增长12.5% [1]。';
  assert.deepEqual(audit(line), []);
  assert.deepEqual(audit(line.replace('2025年', '2024年')), ['3.2%', '12.5%']);
  assert.deepEqual(audit(line.replace('3.2%', '12.5%')), ['12.5%']);
  assert.deepEqual(audit(line.replace('12.5%', '3.2%')), ['3.2%']);
  assert.deepEqual(audit(line.replace('新能源汽车', '燃油汽车')), ['12.5%']);
  assert.equal(categoryRatePair(total, part).detail.year, '2025');
  for (const invalid of [
    part.replace('其中', '另据'),
    part.replace('汽车', '客车'),
    part.replace('销量', '产量'),
    part.replace('95万', '211万'),
    part.replace('万辆', '辆'),
    part.replace('新能源汽车', '汽车'),
  ])
    assert.equal(categoryRatePair(total, invalid), undefined, invalid);
});
