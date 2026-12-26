import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkFinancialLine,
  invalidSource,
} from '../src/lib/agents/search/financialReview.ts';
const mandate = { kind: 'sector', cutoff: '2026-12-20', current: true };
const metadata = {
  evidenceType: 'excerpt',
  url: 'https://www.stats.gov.cn/sj/zxfb/202601/t20260119_1962329.html',
};
test('the review binds a contiguous passage to the cited physical page and rejects template-only pages', () => {
  const quote = '经营活动现金流量净额为正。';
  const pdf = {
    metadata: { ...metadata, url: 'https://example.org/a.pdf' },
    content: '[PDF 第 2 页]\n' + quote + '\n[PDF 第 3 页]\n其中包括预付款。',
  };
  const review = {
    verdict: 'supported',
    sourceIndex: 1,
    page: 2,
    quote,
    basis: '财务报告',
    reversal: '核对预付款',
  };
  const line = '现金流为正 [1]（PDF 第 2 页）。';
  assert.equal(checkFinancialLine(line, review, [pdf], mandate), undefined);
  for (const change of [
    { quote: quote + '其中包括预付款。' },
    { page: 3 },
    { sourceIndex: 2 },
    { quote: '22' },
    { basis: '' },
    { reversal: '' },
  ])
    assert.ok(
      checkFinancialLine(line, { ...review, ...change }, [pdf], mandate),
    );
  const shell = {
    metadata: { ...metadata, title: '国内手机市场运行分析报告' },
    content: '[网页 第 1 段]\n请启用 JavaScript\n国内手机市场 运行分析报告',
  };
  assert.ok(invalidSource(shell, mandate));
  assert.equal(
    invalidSource(
      { ...shell, content: shell.content + '\n全年销量增长。' },
      mandate,
    ),
    undefined,
  );
  for (const bad of [
    { ...pdf, metadata: { ...metadata, evidenceType: 'snippet' } },
    { ...pdf, content: pdf.content.replace(quote, '[OCR 待核]\n' + quote) },
  ])
    assert.ok(checkFinancialLine(line, review, [bad], mandate));
  const gap = {
    ...review,
    verdict: 'disclosed_gap',
    sourceIndex: 0,
    page: 0,
    quote: '',
  };
  assert.ok(checkFinancialLine('交易未披露。', gap, [], mandate));
  assert.equal(
    checkFinancialLine('未披露合同，无法判断价格。', gap, [], mandate),
    undefined,
  );
});
