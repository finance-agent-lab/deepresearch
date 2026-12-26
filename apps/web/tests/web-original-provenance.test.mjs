import assert from 'node:assert/strict';
import test from 'node:test';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { partitionOriginal } from '../src/lib/agents/search/sourceWindows.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';
import { readReportEvidence } from '../src/lib/agents/search/researcher/actions/search/originals.ts';
import { unusablePage } from '../src/lib/agents/search/researcher/actions/search/webQuality.ts';
import { evidencePassages } from '../src/lib/utils/pdfEvidence.ts';
import { sourceReference } from '../src/lib/utils/answerMarkdown.ts';

const budget = reportBudget('gpt-4o', '');
const source = {
  content: '',
  metadata: { url: 'https://example.org/original', title: 'Original' },
};

async function reread(page) {
  const session = {};
  let count = 0;
  const read = async () => {
    count++;
    return { title: 'Original', ...page };
  };
  const first = await readReportEvidence(session, source, read);
  const cached = await readReportEvidence(session, source, read);
  assert.equal(count, 1);
  assert.deepEqual(cached, first);
  return cached;
}

test('short two-column releases survive navigation and footer controls without exempting a menu', async () => {
  for (const [joiner, tableFormat] of [[' | '], ['\t'], [',', 'csv']]) {
    const rows = [
      ['省份', '数量'],
      ...Array.from({ length: 18 }, (_, i) => ['样本', String(i)]),
      ['修订', '35'],
    ].map((cells) => cells.join(joiner));
    const data = await reread({
      content: ['首页', ...rows, '网站地图', '联系我们', '隐私政策'].join('\n'),
      method: 'native',
      tableFormat,
    });
    assert.equal(data.metadata.tableFormat, tableFormat);
    const metadata = { ...data.metadata, query: '省份' };
    assert.equal(unusablePage({ ...data, metadata }), undefined);
    const menu = '首页\n' + '栏目\n'.repeat(20) + '网站地图\n联系我们\n隐私政策';
    assert.equal(unusablePage({ content: menu, metadata }), 'navigation');
  }
});

test('a valid CSV window does not need its own closing quote or independent navigation review', () => {
  const content = '编号,说明\r\n1,"首页\r\n' + '记录\r\n'.repeat(800) + '尾注"\r\n';
  const metadata = {
    ...source.metadata,
    query: '记录',
    tableFormat: 'csv',
    plainBody: true,
    evidenceType: 'excerpt',
    method: 'native',
  };
  const parts = partitionOriginal({ content, metadata }, budget, 480);
  assert.ok(
    parts.some((p) => p.content.includes('1,"首页') && p.metadata.continuesAfter),
  );
  assert.equal(parts.map((p) => p.content).join(''), content);
  for (const part of parts) assert.equal(unusablePage(part), undefined);
});

test('only the producer-declared suffix requires review, even with literal warnings and continued windows', async () => {
  const native =
    '读数为 27。'.repeat(650) +
    '\n文档示例 [OCR 待核] 与 [视觉识别 待核]。\n另有一处订正。';
  const visual = '\n\n[视觉识别 待核]\n网页配图 1\n' + '图中读数为 29。'.repeat(450);
  const original = await reread({
    method: 'native',
    content: native + visual,
    webVisualStart: native.length,
  });
  assert.deepEqual(
    evidencePassages(original).map((p) => [p.text, p.needsReview]),
    [[native, false], [visual, true]],
  );
  const parts = partitionOriginal(original, budget, 480);
  assert.ok(parts.length > 3);
  assert.equal(parts.map((p) => p.content).join(''), original.content);
  for (const part of parts) {
    const provisional = part.metadata.start >= native.length;
    assert.ok(provisional || part.metadata.end <= native.length);
    assert.ok(evidencePassages(part).every((p) => p.needsReview === provisional));
    assert.equal(!!JSON.parse(evidenceContext([part])).pdfNeedsReview, provisional);
    assert.equal(sourceReference(part).detail.includes('待核'), provisional);
  }
});

test('standalone image method, legacy warning and malformed boundaries cannot promote a transcription', async () => {
  const body = '图像上的不确定读数。'.repeat(400);
  for (const page of [
    { content: body, method: 'vision' },
    { content: '[视觉识别 待核]\n' + body },
    { content: body, method: 'native', webVisualStart: 1 },
  ]) {
    const original = await reread(page);
    const parts = partitionOriginal(original, budget, 480);
    assert.ok(parts.length > 1);
    for (const item of [original, ...parts]) {
      assert.ok(evidencePassages(item).every((p) => p.needsReview));
      assert.equal(JSON.parse(evidenceContext([item])).pdfNeedsReview, true);
      assert.match(sourceReference(item).detail, /待核/);
    }
  }
});

test('native manual examples cannot change uploaded text or override a trusted transcription', () => {
  const content = '原生正文。'.repeat(380) + '\n示例 [OCR 待核]。';
  const upload = {
    retrievalMethod: 'original',
    fileId: 'manual',
    url: 'file_id://manual',
    evidenceType: 'excerpt',
  };
  for (const [metadata, expected] of [
    [upload, false],
    [{ ...upload, method: 'vision' }, true],
    [{ ...upload, method: 'ocr' }, true],
    [{ ...upload, needsReview: true }, true],
    [{ ...upload, page: 3 }, true],
  ]) {
    const original = { metadata, content };
    const parts = partitionOriginal(original, budget, 480);
    assert.ok(parts.length > 1);
    for (const item of [original, ...parts]) {
      assert.equal(evidencePassages(item)[0].needsReview, expected);
      assert.equal(!!JSON.parse(evidenceContext([item])).pdfNeedsReview, expected);
    }
  }
});
