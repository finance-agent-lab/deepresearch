import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { tradeNarrative } from '../src/lib/agents/search/tradeNarrative.ts';

const lead =
  '2026年11月我国出口同比录得30.2%，较前值回落5.0个百分点；2026年11月进口同比录得41.8%，较10月提升0.2个百分点。';
const gap = '11月集成电路出口金额和数量同比差额较10月下降了20.0个百分点。';
const rate = '11月集成电路进口数量同比较10月提升3.8个百分点至3.8%。';
const sections =
  '在出口方面，增速回落。' + gap + '\n在进口方面，增速回升。' + rate;
const source = {
  content: '[网页 第 1 段]\n' + lead + '\n' + sections,
  metadata: { evidenceType: 'excerpt', url: 'https://example.com/trade' },
};
const audit = createNumberAudit([source], '分析集成电路进出口', true);

test('the point change and the resulting rate use the observation month', () => {
  const claim = '2026年11月集成电路进口数量同比增长3.8% [1]。';
  assert.deepEqual(audit(claim), []);
  assert.deepEqual(audit('2026年' + rate.slice(0, -1) + ' [1]。'), []);
  assert.deepEqual(
    audit('2026年11月集成电路进口数量同比较上月提高3.8个百分点 [1]。'),
    [],
  );
  for (const [from, to] of [
    ['进口数量', '进口额'],
    ['进口数量', '出口数量'],
    ['增长', '下降'],
    ['增长', '较上月提升'],
    ['2026年', '2025年'],
    ['11月', '10月'],
    ['11月', '前11个月'],
    ['%', '个百分点'],
  ])
    assert.ok(audit(claim.replace(from, to)).length, to);
});

test('a change in the gap belongs to neither individual growth rate', () => {
  const claim =
    '2026年11月集成电路**出口金额与出口数量的同比增速差**较上月收窄20.0个百分点 [1]。';
  assert.deepEqual(audit(claim), []);
  assert.deepEqual(audit(claim.replace('2026年11月', '同月')), []);
  assert.deepEqual(audit('2026年' + gap.slice(0, -1) + ' [1]。'), []);
  for (const [from, to] of [
    ['出口金额与出口数量的同比增速差', '出口额同比'],
    ['出口金额与出口数量的同比增速差', '出口数量同比'],
    ['出口金额与出口数量的同比增速差', '进口金额和数量同比差额'],
    ['2026年', '2025年'],
    ['11月', '10月'],
    ['上月', '9月'],
    ['收窄', '扩大'],
    ['个百分点', '%'],
  ])
    assert.deepEqual(
      audit(claim.replace(from, to)),
      ['20.0' + (to === '%' ? '%' : '个百分点')],
      to,
    );
});

test('do not borrow the year from an unrelated or ambiguous lead', () => {
  for (const intro of [
    '发布时间：2026年11月。',
    lead + '\n',
    lead.replace('2026年', '2025年'),
    lead.replace('11月', '1月'),
    lead.replace('我国出口', '预计出口'),
  ]) {
    const content = intro + '\n' + sections;
    assert.equal(tradeNarrative(content), content);
  }
  assert.ok(
    audit('原文为“2026年' + rate + '” [1]。').some((issue) =>
      issue.includes('引文未匹配原文'),
    ),
  );
});
