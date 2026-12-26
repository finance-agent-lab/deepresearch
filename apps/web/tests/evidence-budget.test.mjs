import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceContext,
  quoteLocation,
} from '../src/lib/agents/search/evidence.ts';

const query = '样本公司 2025年 年度报告 现金流';
const page = (n, body) => `[PDF 第 ${n} 页]\n${body}`;
const filing = (id, content, metadata = {}) => ({
  content,
  metadata: {
    query,
    title: '样本公司 2025年度报告',
    url: `https://example.org/${id}.pdf`,
    evidenceType: 'excerpt',
    ...metadata,
  },
});

test('complete evidence preserves review warnings and never invents a location', () => {
  const early = '前文。'.repeat(400);
  const cash = '经营活动产生的现金流量净额 739.66 万元';
  for (const warning of [
    '[OCR 待核]',
    '[视觉识别 待核]',
    '[文字层损坏 待核]',
  ]) {
    const item = filing(1, page(6, warning + '\n' + early + '\n' + cash));
    const clipped = JSON.parse(evidenceContext([item]));
    assert.ok(clipped.content.startsWith(page(6, warning)));
    assert.equal(clipped.pdfNeedsReview, true);
    assert.ok(clipped.content.includes(cash));
  }
  const article = filing(2, '[网页 第 21 段]\n' + early + '\n' + cash);
  assert.ok(
    JSON.parse(evidenceContext([article])).content.startsWith(
      '[网页 第 21 段]',
    ),
  );
  for (const metadata of [
    { query: '' },
    { unverified: true },
    { method: 'ocr' },
  ]) {
    const item = filing(3, page(5, early) + '\n\n' + page(8, cash), metadata);
    const clipped = JSON.parse(evidenceContext([item])).content;
    assert.ok(clipped.startsWith(page(5, '前文。')) && clipped.includes(cash));
  }
  const huge = filing(4, page(9, '营业收入' + '7'.repeat(2000)));
  const fallback = JSON.parse(evidenceContext([huge])).content;
  assert.equal(fallback, huge.content);
  const first = page(1, '说明'.repeat(300));
  const clippedPage = filing(5, first + '\n\n' + page(2, early), { query: '' });
  assert.equal(
    JSON.parse(evidenceContext([clippedPage])).content,
    clippedPage.content,
  );
});

test('the actual measurement survives the end of a long sentence', () => {
  const lead = page(
    2,
    'Early observations. '.repeat(7) + 'The measurement was inconclusive.',
  );
  const source = filing(
    1,
    lead + ' Among sampled firms the rate was 12.33% in 2023.',
    { query: '' },
  );
  assert.equal(JSON.parse(evidenceContext([source])).content, source.content);
});

test('writing and calculation pointers never borrow a literal offset from a different page', () => {
  const quote = '本期营业收入 100 万元';
  const tabbed = '本期营业收入\t100\t万元';
  const record = filing(1, page(3, quote) + '\n' + page(8, tabbed));
  assert.deepEqual(quoteLocation(record, quote, 8), { quote });
  const { start, end } = quoteLocation(record, tabbed, 8);
  assert.equal(record.content.slice(start, end), tabbed);
  assert.deepEqual(quoteLocation(record, quote, 0), { quote });
  assert.deepEqual(quoteLocation(filing(1, page(8, '[OCR 待核]\n' + quote)), quote, 8), { quote });
});

test('same-page writing pointers select exact decoded spans and retain ambiguous quotes', () => {
  const same = '实际交付量待核实';
  const up = '销量上升而收入持平';
  const down = '毛利却下降';
  const record = filing(
    1,
    page(5, '📌<原文>\n' + [same, up, down, same].join('。')),
  );
  const original = JSON.parse(evidenceContext([record])).content;
  for (const quote of [up, down]) {
    const { start, end } = quoteLocation(record, quote);
    assert.equal(original.slice(start, end), quote);
  }
  assert.deepEqual(quoteLocation(record, same), { quote: same });
  const normalized = '销量上升 而收入持平';
  assert.deepEqual(quoteLocation(record, normalized), { quote: normalized });
});
