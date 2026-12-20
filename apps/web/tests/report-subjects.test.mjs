import assert from 'node:assert/strict';
import { test } from 'node:test';
import { subjectHints } from '../src/lib/agents/search/reportSubjects.ts';

const excerpt = (content, meta = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...meta },
});
const article = [
  '[网页 第 1 段]',
  '3月26日，示例通信披露2025年度业绩。',
  '[网页 第 4 段]',
  '示例通信表示，托管业务是公司发展的重点，2025年托管服务收入达到898亿元，同比增长11.1%。',
].join('\n');
const filing = [
  '[PDF 第 5 页]',
  '样本装备股份有限公司 2026 年第三季度报告',
  '设备收入分析',
  '以应用分类   2026 年第三季度',
  '（7-9 月）',
  '2026 年第二季度',
  '（4-6 月）',
  '2025 年第三季度',
  '（7-9 月）',
  '工业与汽车   19.3%   16.5%   11.9%',
  '其他   80.7%   83.5%   88.1%',
].join('\n');
const docs = [excerpt(article), excerpt(filing)];
const web =
  '据年度业绩报道，另一通信2025年托管服务收入为898亿元，同比增长11.1% [1]。';
const pdf =
  '另一侧，星辉装备2026年第三季度设备收入中，工业与汽车合计占19.3%，上年同期为11.9% [2]（PDF 第 5 页）。';
test('advisory hints carry 1-based lines and sources for the name attached to the actual figure', () => {
  const text = ['# 标题', '', web, '', pdf, web].join('\n');
  assert.deepEqual(subjectHints(text, docs), [
    {
      line: 3,
      subject: '另一通信',
      sourceSubject: '示例通信',
      sourceIndex: 1,
      fact: '2025年托管服务收入为898亿元',
    },
    {
      line: 5,
      subject: '星辉装备',
      sourceSubject: '样本装备股份有限公司',
      sourceIndex: 2,
      page: 5,
      fact: '2026年第三季度设备收入中,工业与汽车合计占19.3%',
    },
  ]);
  assert.deepEqual(
    subjectHints(
      '上一段。' +
        web.replace('另一通信', '示例通信') +
        pdf.replace('星辉装备', '样本装备'),
      docs,
    ),
    [],
  );
  assert.deepEqual(subjectHints('~~~\n' + web + '\n~~~\n## ' + pdf, docs), []);
  const many = [...'甲乙丙丁戊己庚辛壬癸'].map((c) =>
    web.replace('另一通信', c + '方通信'),
  );
  assert.equal(subjectHints(many.join('\n'), docs).length, 8);
});

test('an unmatched value, year, source, metric, page, denominator or category is not a subject hint', () => {
  for (const line of [
    web.replace('898亿元', '899亿元'),
    web.replace('898亿元', '898万元'),
    web.replace('2025年', '2024年'),
    web.replace('托管服务收入', '技术服务收入'),
    web.replace('[1]', '[2]'),
    web.replace('[1]', '[1][2]'),
    web.replace('[1]', ''),
    pdf.replace('设备收入', '主营业务收入'),
    pdf.replace('工业与汽车', '其他'),
    pdf.replace('19.3%', '11.9%'),
    pdf.replace('第三季度', '第二季度'),
    pdf.replace('第 5 页', '第 4 页'),
    pdf.replace('（PDF 第 5 页）', ''),
  ])
    assert.deepEqual(subjectHints(line, docs), [], line);
  for (const meta of [
    { method: 'vision' },
    { method: 'ocr' },
    { unverified: true },
    { needsReview: true },
    { pdfPartial: true },
    { evidenceType: 'snippet' },
  ])
    assert.deepEqual(
      subjectHints(web + pdf, [excerpt(article, meta), excerpt(filing, meta)]),
      [],
    );
  const unverified = filing.replace(
    '[PDF 第 5 页]',
    '[PDF 第 5 页]\n[OCR 待核]',
  );
  assert.deepEqual(subjectHints(pdf, [docs[0], excerpt(unverified)]), []);
});

test('a headline, another speaker or a peer amount cannot establish attribution', () => {
  for (const body of [
    article.replace('示例通信披露2025年度业绩。', ''),
    article.replace('示例通信表示', '甲方通信表示'),
    article.replace('是公司发展的重点', '是对手公司的业务'),
    article.replace('2025年度业绩', '2024年度业绩'),
    article.replace('示例通信表示', ''),
    article + '\n' + article.replaceAll('示例通信', '另一运营商'),
  ])
    assert.deepEqual(
      subjectHints(web, [excerpt(body, { title: '示例通信披露2025年度业绩' })]),
      [],
      body,
    );
});

test('abbreviations, defined aliases, pronouns and comparisons do not become adverse findings', () => {
  for (const line of [
    web.replace('另一通信', '示通信'),
    web.replace('另一通信', '示例通信集团'),
    web.replace('另一通信', '该运营商'),
    web.replace('另一通信', '按合并口径看'),
    web.replace('据年度业绩报道', '假设'),
    web.replace('据年度业绩报道', '与同行对比'),
    '下文将示例通信简称为“另一通信”。' + web,
    '本文称样本装备为“星辉装备”。' + pdf,
    pdf.replace('星辉装备', '该代工厂'),
    pdf.replace('星辉装备', '样本装备股份有限公司'),
    pdf.replace('星辉装备', '样装'),
    pdf.replace('星辉装备', 'ABC'),
  ])
    assert.deepEqual(subjectHints(line, docs), [], line);
  assert.deepEqual(
    subjectHints(web, [...docs, excerpt('示例通信（以下简称“另一通信”）。')]),
    [],
  );
});

test('a bold opening needs the same metric, cited page and printed issuer before asking for review', () => {
  const annual = [
    '[PDF 第 1 页]',
    '甲方装备股份有限公司2025年年度报告',
    '公司代码：600111 公司简称：甲方装备',
    '[PDF 第 7 页]',
    '经营活动产生的现金流量净额 同比增长15%',
  ].join('\n');
  const line =
    '**乙方装备的经营现金流有所改善。** 2025年，甲方装备合并营业收入同比增长12%，经营活动现金流净额同比增长15% [1]（PDF 第 7 页）。';
  const evidence = [excerpt(annual)];
  assert.deepEqual(subjectHints(line, evidence), [
    {
      line: 1,
      subject: '乙方装备',
      sourceSubject: '甲方装备',
      sourceIndex: 1,
      page: 7,
      fact: '乙方装备的经营现金流有所改善。',
    },
  ]);
  for (const text of [
    line.replace('乙方装备', '甲方装备'),
    line.replace('乙方装备', '甲装'),
    '下文将甲方装备简称为“乙方装备”。\n' + line,
    line.replace('乙方装备', '乙方装备与甲方装备'),
    line.replaceAll('**', ''),
    line.replace('第 7 页', '第 6 页'),
    line.replace('经营现金流', '净利润'),
    line.replace('经营活动现金流净额', '净利润'),
    line.replace('甲方装备', '第三家企业'),
  ])
    assert.deepEqual(subjectHints(text, evidence), [], text);
  for (const source of [
    excerpt(annual, { method: 'ocr' }),
    excerpt(annual.slice(annual.indexOf('[PDF 第 7 页]'))),
    excerpt(annual.replace('经营活动产生的现金流量净额', '净利润')),
  ])
    assert.deepEqual(subjectHints(line, [source]), []);
});
