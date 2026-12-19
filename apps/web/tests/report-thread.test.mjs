import test from 'node:test';
import assert from 'node:assert/strict';
import { reportThread } from '../src/lib/prompts/search/report.ts';
import { researchSourceError } from '../src/lib/hooks/researchMode.ts';

const local = '仅看附件，比较两个方案';
const links = '只参考给定链接 https://example.org/report';
const check = (query, earlier, files = 0, sources = ['web']) =>
  researchSourceError('deepResearch', query, sources, files, earlier);

test('edits and chapter questions keep the original task through intervening follow-ups', () => {
  const previous = [local, '继续分析回款风险', '那利润呢？'];
  for (const query of [
    '精简到三百字',
    '再精简一点',
    '请翻译成英文',
    '写得更专业一些',
    '第 2 章再多解释一些',
    '保持原有约束，细化结论。',
  ]) {
    const thread = reportThread(query, ['城市热岛', ...previous]);
    assert.equal(thread.policy, 'local', query);
    assert.deepEqual(thread.previous, previous, query);
    assert.match(check(query, previous), /附件/, query);
    assert.equal(check(query, previous, 1), undefined, query);
  }
});

test('English follow-ups resolve the active report across language changes', () => {
  const previous = [
    'Only use the attached PDF to compare costs.',
    'What about delivery times?',
    '继续分析两个方案的弱点',
  ];
  for (const query of [
    'Please shorten it.',
    'Expand section 2.',
    'What about the second option?',
    'Please translate into Chinese.',
  ]) {
    const thread = reportThread(query, previous);
    assert.equal(thread.policy, 'local', query);
    assert.deepEqual(thread.previous, previous, query);
  }
});

test('negations never grant permission to search, including after a public turn', () => {
  for (const query of [
    '继续补查，不允许联网',
    '同口径，先不要再联网',
    '继续，但禁止查外网',
    '继续，不得使用任何外部资料',
    'Continue, but do not search the web.',
    'Continue, but do not use online sources.',
  ]) {
    for (const earlier of [[local], ['可以联网，比较两个方案']]) {
      assert.equal(reportThread(query, earlier).policy, 'local', query);
      assert.match(check(query, earlier), /附件/, query);
    }
  }
});

test('the latest explicit change of sources also applies to subsequent edits', () => {
  for (const query of [
    '继续比较，改用公开来源',
    '再分析一下，可以联网核对',
    'Continue and search the web for recent data.',
  ]) {
    assert.equal(reportThread(query, [local]).policy, 'open', query);
    assert.equal(check(query, [local]), undefined, query);
    assert.equal(check('再展开一点', [local, query]), undefined, query);
    assert.match(check('继续，只使用附件', [local, query]), /附件/, query);
  }
});

test('link restrictions carry forward without reusing or granting access to old URLs', () => {
  const previous = [local, '继续，但' + links];
  assert.equal(reportThread('再展开一点', previous).policy, 'links');
  assert.match(check('再展开一点', previous, 1), /本条问题/);
  const query = '继续分析 https://example.org/next';
  assert.match(check(query, previous, 1, ['academic']), /网页/);
  assert.equal(check(query, previous), undefined);
  assert.match(check('继续，但只参考附件', previous), /附件/);
});

test('a new subject resets the thread, including when the new prompt contains follow-up words', () => {
  for (const query of [
    '新话题，继续看美国大选',
    '换个问题，那城市热岛呢？',
    'New topic: what about battery recycling?',
    '太阳能电池技术进展',
  ]) {
    const previous = [local, '继续比较'];
    const thread = reportThread(query, previous);
    assert.deepEqual(thread.previous, [], query);
    assert.equal(thread.policy, 'open', query);
    assert.equal(check(query, previous), undefined, query);
    assert.deepEqual(
      reportThread('再展开一点', [...previous, query]).previous,
      [query],
    );
  }
  assert.match(check('新话题，仅看附件研究电池', [links]), /附件/);
});

test('a negated reference to public material cannot reopen the web', () => {
  for (const q of [
    '继续，不可以查网页',
    '继续，请不要再使用公开来源',
    '继续，不要再结合公开资料',
    '继续，并非允许联网',
    '继续，但不允许使用任何外部数据',
  ])
    assert.equal(reportThread(q, [local]).policy, 'local', q);
});

test('edits without a new subject and standalone topics use different histories', () => {
  for (const q of [
    '把刚才的分析整理成表格',
    '改写一下',
    '用英文再回答一遍',
    '列出证据和出处',
    '再细一点',
    '风险有哪些？',
    'How does this compare?',
  ])
    assert.deepEqual(reportThread(q, [local]).previous, [local], q);
  for (const q of [
    '详细研究中国半导体行业',
    '分析一下全国光伏装机量',
    '为什么海洋是蓝色的？',
    'Research the US IT industry',
    'Apple and its competitors',
  ])
    assert.deepEqual(reportThread(q, [local]).previous, [], q);
});
