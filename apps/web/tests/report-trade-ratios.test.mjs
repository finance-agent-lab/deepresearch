import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tradeRatios } from '../src/lib/agents/search/reportTradeRatios.ts';

const title = '中华人民共和国2025年国民经济和社会发展统计公报';
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    title: title + ' - 国家统计局',
    url: 'https://www.stats.gov.cn/sj/zxfbhjd/202602/t20260228_1962662.html',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
const outbound = `[网页 第 212 段]
表11 2025年主要商品出口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 222 段]
集成电路 | 亿个 | 3495 | 17.4 | 14442 | 27.4`;
const inbound = `[网页 第 228 段]
表12 2025年主要商品进口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 241 段]
集成电路 | 亿个 | 5917 | 7.8 | 30355 | 10.7`;
const paired = [outbound, inbound].join('\n\n');

test('compares same-bulletin annual flows with printed rates and a one-based citation', () => {
  const notes = tradeRatios([source('媒体转述'), source(paired)]);
  assert.equal(notes.length, 1);
  const [{ sourceIndex, segment, text, page }] = notes;
  assert.equal(sourceIndex, 2);
  assert.equal(segment, '集成电路');
  assert.equal(page, undefined);
  assert.doesNotMatch(text, /\n/);
  assert.match(
    text,
    /国家统计局2025年公报.*人民币亿元.*亿个.*推算.*平均单位货值/,
  );
  assert.match(
    text,
    /出口（表11）为 \(1 \+ 27\.4%\) ÷ \(1 \+ 17\.4%\) − 1 ≈ 8\.52%/,
  );
  assert.match(
    text,
    /进口（表12）为 \(1 \+ 10\.7%\) ÷ \(1 \+ 7\.8%\) − 1 ≈ 2\.69% \[2\]/,
  );
  assert.match(text, /商品组合.*同规格.*成交价/);
});

test('other commodities, declines, equal rates and very small changes retain precision', () => {
  const row = (rates) =>
    outbound.replace(/集成电路 .+/, '汽车 | 万辆 | 1,000 | ' + rates);
  const note = (rates) => tradeRatios([source(row(rates), { title })])[0];
  const { segment, text } = note('−20 | 1,200 | -10');
  assert.equal(segment, '汽车');
  assert.match(text, /万辆.*出口.*\(1 − 10%\) ÷ \(1 − 20%\) − 1 = 12\.5%/);
  assert.doesNotMatch(text, /进口/);
  assert.match(note('25 | 100 | 0').text, / = -20%/);
  assert.match(note('5 | 100 | 5').text, / = 0%/);
  assert.match(
    note('0 | 100 | 0.00000000000000001').text,
    / = 0\.00000000000000001%/,
  );
  assert.match(note('0 | 100 | 1.005').text, /≈ 1\.01%/);
});

test('only accepts intact annual rows from the matching original statistical bulletin', () => {
  for (const metadata of [
    { title: title + '解读' },
    { title: title.replace('2025', '2024') },
    { title: '某省2025年国民经济和社会发展统计公报' },
    { url: 'https://www.stats.gov.cn.example.org/bulletin' },
    { url: 'https://www.gov.cn/reprint' },
    { url: 'blob:https://www.stats.gov.cn/test' },
    { url: 'invalid' },
    { url: undefined },
    { evidenceType: 'snippet' },
    { method: 'vision' },
    { method: 'ocr' },
    { fileId: 'local' },
    { page: 2 },
    { unverified: true },
  ])
    assert.deepEqual(
      tradeRatios([source(paired, metadata)]),
      [],
      JSON.stringify(metadata),
    );
});

test('rejects monthly, production, unlabeled, incomplete, OCR and misaligned data', () => {
  for (const row of [
    outbound.replace('2025年', '2025年1—11月'),
    outbound.replace('出口', '进出口'),
    outbound.replace('出口', ''),
    outbound.replace('亿个', '亿元'),
    outbound.replace('亿元', '亿美元'),
    outbound.replace('比上年增长', '比上月增长'),
    outbound.replace('同表 ', ''),
    outbound.replace('网页 第 212 段', 'PDF 第 1 页'),
    outbound.replace('表11', '[OCR 待核]\n表11'),
    outbound.replace('集成电路', '合计'),
    outbound.replace('集成电路', '集成电路预测'),
    outbound.replace('14442 | 27.4', ''),
    outbound.replace('17.4', '—'),
    outbound.replace('17.4', '1 7.4'),
    outbound.replace('17.4', '17.4 | 8.6'),
    `[网页 第 70 段]
表3 2025年规模以上工业主要产品产量及其增长速度[23]
产品名称 | 单位 | 产量 | 比上年增长（%）
同表 [网页 第 93 段]
集成电路 | 亿块 | 4842.8 | 10.9`,
  ])
    assert.deepEqual(tradeRatios([source(row)]), [], row);
  assert.deepEqual(
    tradeRatios([
      source(outbound.replace('17.4', '—')),
      source(outbound.replace('27.4', '—')),
    ]),
    [],
  );
});

test('zero or negative levels and nonpositive growth factors are inadmissible', () => {
  for (const row of [
    outbound.replace('3495', '0'),
    outbound.replace('14442', '-2'),
    outbound.replace('17.4', '-100'),
    outbound.replace('17.4', '-100.1'),
    outbound.replace('27.4', '-100'),
  ])
    assert.deepEqual(tradeRatios([source(row)]), []);
});

test('deduplicates per commodity, rejects conflicts and never crosses citations or years', () => {
  const notes = tradeRatios([source(inbound), source(paired + '\n' + paired)]);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /出口.*进口.*\[2\]/);
  const single = tradeRatios([source(inbound), source(outbound)]);
  assert.equal(single.length, 1);
  assert.doesNotMatch(single[0].text, /出口/);
  assert.match(single[0].text, /进口.*\[1\]/);
  const old = source(paired.replaceAll('2025', '2024'), {
    title: title.replace('2025', '2024'),
  });
  const recent = tradeRatios([old, source(outbound)]);
  assert.equal(recent.length, 1);
  assert.match(recent[0].text, /2025年.*出口.*\[2\]/);
  assert.doesNotMatch(recent[0].text, /进口/);
  assert.deepEqual(
    tradeRatios([source(paired), source(outbound.replace('27.4', '27.5'))]),
    [],
  );
  assert.deepEqual(tradeRatios([source(paired.replace('表12', '表11'))]), []);
  assert.deepEqual(tradeRatios([source(paired.replace('亿个', '万吨'))]), []);
  const different = tradeRatios([source(paired.replace('集成电路', '处理器'))]);
  assert.deepEqual(
    different.map((r) => r.segment),
    ['处理器', '集成电路'],
  );
  assert.doesNotMatch(different[0].text, /进口/);
  assert.doesNotMatch(different[1].text, /出口/);
});
