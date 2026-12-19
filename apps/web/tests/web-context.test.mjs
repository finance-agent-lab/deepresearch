import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceContext,
  selectEvidence,
} from '../src/lib/agents/search/evidence.ts';
import { unusablePage } from '../src/lib/agents/search/researcher/actions/search/webQuality.ts';

const paragraph = (n, body) => `[网页 第 ${n} 段]\n${body}`;
const article = (content, metadata) => ({
  content,
  metadata: {
    query: '样本企业 产能利用率',
    title: '样本企业半年报',
    url: 'https://example.org/results',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
const preview = (s, size) => JSON.parse(evidenceContext([s], size)).content;

test('budgeted evidence keeps the requested measurement at its original web location', () => {
  const finding = paragraph(131, '二季度产能利用率由 70.8% 提升至 73.9%。');
  const text = [
    paragraph(1, '相关公告。'.repeat(108)),
    paragraph(131, '行业概况。'.repeat(96)),
    finding,
  ].join('\n\n');
  const early = Array.from({ length: 11 }, (_, i) =>
    article(paragraph(1, '一般说明。'.repeat(300) + i), {
      url: 'https://example.org/' + i,
      query: '一般说明',
    }),
  );
  const selected = selectEvidence([[...early, article(text)]], 'speed');
  assert.equal(selected.length, 12);
  assert.ok(selected.reduce((n, s) => n + s.content.length, 0) <= 14000);
  const kept = selected.at(-1);
  assert.equal(kept.metadata.url, article(text).metadata.url);
  assert.ok(kept.content.length <= 800 && kept.content.endsWith(finding));
  assert.equal(preview(kept, finding.length), finding);
});

test('English passages retain source order and complete table pairs within the budget', () => {
  const prose = paragraph(25, 'Solar output rebounded in the second quarter.');
  const table = paragraph(
    40,
    '2025 Q2\nCommodity | Output (GWh)\n同表 [网页 第 156 段]\nSolar | 1,982',
  );
  const source = article(
    [paragraph(1, 'Summary. '.repeat(50)), prose, table].join('\n\n'),
    { query: 'SOLAR output 2025' },
  );
  const both = prose + '\n\n' + table;
  assert.equal(preview(source, both.length), both);
  assert.equal(preview(source, both.length - 1), table);
  assert.equal(preview(source, table.length), table);
});

test('the lead retains a complete dated sentence when it fits beside the result', () => {
  const lead = paragraph(2, '样本企业在 2025 年披露可比口径。');
  const result = paragraph(7, '产能利用率从 71.2% 升至 72.6%。');
  const source = article(lead + '说明'.repeat(90) + '。\n\n' + result);
  const both = lead + '\n\n' + result;
  assert.equal(preview(source, both.length), both);
  assert.equal(preview(source, both.length - 1), result);
});

test('web reranking leaves uploads, mixed locations and unverified text on their original path', () => {
  const head = paragraph(1, '公告。'.repeat(90));
  const target = paragraph(88, '产能利用率达到 88.7%。');
  for (const item of [
    article(head + '\n\n' + target, { method: 'ocr' }),
    article(head + '\n\n' + target, { method: 'vision' }),
    article(head + '\n\n' + target, { unverified: true }),
    article(head + '\n\n' + target, { query: '' }),
    article(head + '\n\n' + target, { url: 'file_id://a', fileId: 'a' }),
    article(head + '\n\n[PDF 第 5 页]\n文件内容\n\n' + target),
    article(head + '\n\n[OCR 待核]\n' + target),
  ]) {
    const excerpt = preview(item, 100);
    assert.ok(excerpt.startsWith('[网页 第 1 段]'));
    assert.ok(excerpt.length <= 100 && !excerpt.includes('88.7'));
  }
});

test('native and transcribed web figures keep separate citation indices', () => {
  const source = article(
    [
      paragraph(1, '导语。'.repeat(110)),
      paragraph(8, '产能利用率为 82.5%。'),
      paragraph(9, '[视觉识别 待核]\n产能利用率为 88.7%。'),
    ].join('\n\n'),
  );
  const records = selectEvidence([[source]], 'quality');
  const [native, visual] = evidenceContext(records, 90)
    .split('\n')
    .map(JSON.parse);
  assert.equal(native.index, 1);
  assert.equal(native.content, paragraph(8, '产能利用率为 82.5%。'));
  assert.equal(visual.index, 2);
  assert.equal(visual.pdfNeedsReview, true);
  assert.equal(
    visual.content,
    paragraph(9, '[视觉识别 待核]\n产能利用率为 88.7%。'),
  );
});

test('a split web challenge is excluded without suppressing articles discussing it', () => {
  const body =
    '{"l1":"var arg1=\'abc123\';", "l2":"GET"}{"_waf_id":"1-abc+def/ghi","_waf_flag":0}';
  const challenge =
    paragraph(1, body) + '\n\n' + paragraph(1, 'abc'.repeat(200));
  const page = article(challenge);
  assert.equal(unusablePage(page), 'template');
  assert.equal(unusablePage(article(challenge, { query: '' })), 'template');
  assert.deepEqual(selectEvidence([[page]], 'quality'), []);
  assert.equal(
    unusablePage(article(challenge + '\n样本企业收到这段响应。')),
    undefined,
  );
  assert.equal(
    unusablePage(article(paragraph(1, '样本企业故障记录\n' + body))),
    undefined,
  );
});
