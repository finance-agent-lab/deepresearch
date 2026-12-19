import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { tradeNarrative } from '../src/lib/agents/search/tradeNarrative.ts';

const anchor = '进入2026年，中国集成电路出口快速增长。';
const reported =
  '海关数据显示，今年前7个月，中国集成电路出口总额达2160亿美元，同比增长99.5%';
const comparator = '，这一数字已超过2025年全年出口总额';
const month = '，其中7月单月出口额387.4亿美元，同比增速高达116.57%。';
const text = anchor + reported + comparator + month;
const dated = reported.replace('今年', '2026年');
const source = {
  metadata: { evidenceType: 'excerpt', url: 'https://example.org/trade' },
  content: '[网页 第 6 段]\n' + text,
};

test('the annual comparator does not date the year-to-date or single-month trade observation', () => {
  assert.equal(
    tradeNarrative(text),
    anchor +
      dated +
      '。这一数字已超过2025年全年出口总额。其中2026年7月单月出口额387.4亿美元，同比增速高达116.57%。',
  );
  assert.equal(
    tradeNarrative(dated + comparator + '。'),
    dated + '。这一数字已超过2025年全年出口总额。',
  );
  const imports = text.replaceAll('出口', '进口');
  assert.match(
    tradeNarrative(imports),
    /2026年前7个月，中国集成电路进口总额达2160亿美元，同比增长99\.5%。/,
  );
});

test('no year inferred from a date, another paragraph, an intervening sentence or an ambiguous antecedent', () => {
  for (const intro of [
    '',
    '发布时间 2026年8月1日。',
    anchor + '\n',
    anchor + '据称。',
    '进入2026年，中国集成电路进口增长。',
    '进入2026年，预计出口增长。',
    '进入2026年，出口比2025年更快。',
  ]) {
    const before = intro + reported + comparator + month;
    assert.equal(tradeNarrative(before), before);
  }
  const unrelated = text.replace('出口总额达', '营业收入达');
  assert.equal(tradeNarrative(unrelated), unrelated);
  const otherPeriod = dated + '，2024年出口额为100亿美元' + comparator + month;
  assert.equal(tradeNarrative(otherPeriod), otherPeriod);
});

test('strict evidence checks preserve original values, years, windows, directions and quote text', () => {
  const audit = createNumberAudit([source], '中国半导体行业研究', true);
  const claim = '2026年前7个月集成电路出口额为2160亿美元，同比增长99.5% [1]。';
  assert.deepEqual(audit(claim), []);
  assert.deepEqual(audit(claim.replace('2160', '2161')), ['2161亿美元']);
  for (const [old, replacement] of [
    ['2026年', '2025年'],
    ['前7个月', '前6个月'],
    ['前7个月', '全年'],
    ['出口额', '进口额'],
    ['亿美元', '亿元'],
  ]) {
    assert.ok(audit(claim.replace(old, replacement)).length, replacement);
  }
  assert.equal(source.content, '[网页 第 6 段]\n' + text);
  assert.ok(
    audit('原文为“' + dated + '” [1]。').some((issue) =>
      issue.includes('引文未匹配原文'),
    ),
  );
});

test('monthly and cumulative amounts and rates stay in their own periods', () => {
  const audit = createNumberAudit([source], '中国半导体行业研究', true);
  const monthly =
    '2026年7月中国集成电路出口额387.4亿美元，同比增速高达116.57% [1]。';
  const cumulative =
    '2026年1—7月中国集成电路出口额达2160亿美元，同比增长99.5% [1]。';
  assert.deepEqual(audit(monthly), []);
  assert.deepEqual(audit(cumulative), []);
  assert.deepEqual(audit(monthly.replace('7月', '前7个月')), [
    '387.4亿美元',
    '116.57%',
  ]);
  assert.deepEqual(audit(cumulative.replace('1—7月', '7月')), [
    '2160亿美元',
    '99.5%',
  ]);
});

test('a second undated lead cannot reassign a dated rate to the comparator or a single month', () => {
  const lead = '前7个月集成电路出口额同比激增99.5%，已超2025年全年。';
  const item = {
    ...source,
    content: '[网页 第 1 段]\n' + lead + '\n\n' + source.content,
  };
  const audit = createNumberAudit([item], '半导体贸易', true);
  assert.deepEqual(audit('2026年前7个月集成电路出口额增长99.5% [1]。'), []);
  assert.deepEqual(audit('2026年7月单月集成电路出口额387.4亿美元 [1]。'), []);
  for (const p of ['2025年前7个月', '2025年全年', '2026年7月', '2026年上半年'])
    assert.deepEqual(audit(p + '集成电路出口额增长99.5% [1]。'), ['99.5%']);
});
