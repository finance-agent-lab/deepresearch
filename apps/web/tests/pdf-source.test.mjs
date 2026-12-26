import test from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { partitionOriginal } from '../src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { evidenceTokens } from '../src/lib/agents/search/evidence.ts';
import { extractPdfText } from '@vane/pdf';
import { downloadSource } from '../src/lib/pdfSource.ts';
import { evidencePassages, IncompletePdfReading } from '../src/lib/utils/pdfEvidence.ts';
import { searchError } from '../src/lib/agents/search/errors.ts';
import { sourceReference } from '../src/lib/utils/answerMarkdown.ts';

test('rescan errors expose the coverage gap without exposing parser text', () => {
  const message = searchError(new IncompletePdfReading({
    scannedPages: 6, totalPages: 17, readablePages: 4,
    truncated: 'timeout', partialPage: 6,
    errors: [{ page: 2, reason: 'sensitive parser content' }],
    damagedPages: [], ocr: [],
  }));
  assert.match(message, /解析超时/);
  assert.match(message, /第 2 页解析出错/);
  assert.match(message, /第 6 页未读完/);
  assert.match(message, /从第 7 页起未扫描/);
  assert.doesNotMatch(message, /sensitive/);
});

function segmentedPdf(items) {
  const labels = {
    native: '',
    vision: '[视觉识别 待核]\n',
    damaged: '[文字层损坏 待核]\n',
    ocr: '[OCR 待核]\n',
  };
  let content = '';
  const pdfSegments = items.map(([page, method, body]) => {
    if (content) content += '\n\n';
    const start = content.length;
    const marker = '[PDF 第 ' + page + ' 页]\n' + labels[method];
    content += marker + body;
    return {
      start,
      body: start + marker.length,
      end: content.length,
      page,
      method,
    };
  });
  return {
    content,
    metadata: {
      pdfSegments,
      url: 'https://manual.example/a.pdf',
      evidenceType: 'excerpt',
    },
  };
}

test('literal page markers cannot move native text or promote a visual transcript after a cut', () => {
  const source = segmentedPdf([
    [1, 'native', '操作说明\n[PDF 第 99 页]\n示例后仍在第一页。'],
    [1, 'vision', '抄录内容。'.repeat(800) + '\n[PDF 第 2 页]\n待核的尾注。'],
    [2, 'native', '第二页原生正文。'],
  ]);
  const { content } = source;
  assert.equal(sourceReference(source, 99), undefined);
  assert.equal(sourceReference(source, 2).excerpt, '第二页原生正文。');
  const parts = partitionOriginal(source, reportBudget('gpt-4o', {}), 640);
  assert.ok(parts.length > 2);
  assert.equal(parts.map((p) => p.content).join(''), content);
  const passages = parts.flatMap(evidencePassages);
  const tail = passages.find((p) => p.text.includes('待核的尾注'));
  assert.equal(tail.page, 1);
  assert.equal(tail.needsReview, true);
  assert.equal(passages.at(-1).page, 2);
  assert.equal(passages.at(-1).needsReview, false);
  assert.ok(!passages.some((p) => p.page === 99));
});

test('a page reference keeps each reading separate and leaves ordinary native pages unchanged', () => {
  const source = segmentedPdf([
    [4, 'native', '金额 12。'],
    [4, 'vision', '金额 21。'],
    [8, 'native', '附录。'],
  ]);
  const page = sourceReference(source, 4);
  assert.equal(page.excerpt, '【原生文字】金额 12。 【视觉识别待核】金额 21。');
  assert.equal(page.previewOnly, false);
  assert.match(page.detail, /原生文字、视觉识别待核.*摘录页 4/);
  assert.equal(page.href, 'https://manual.example/a.pdf#page=4');
  const appendix = sourceReference(source, 8);
  assert.equal(appendix.excerpt, '附录。');
  assert.equal(appendix.detail, '原文摘录 · 摘录页 8');
  assert.equal(
    sourceReference(source).excerpt,
    '【第 4 页 · 原生文字】金额 12。 【第 4 页 · 视觉识别待核】金额 21。 【第 8 页 · 原生文字】附录。',
  );
});

test('a long first layer cannot hide a short correction or change the underlying source', () => {
  const body = '页面记录。'.repeat(500);
  const source = segmentedPdf([
    [9, 'native', body],
    [9, 'vision', '尾注修正为 23。'],
  ]);
  const original = structuredClone(source);
  const ref = sourceReference(source);
  assert.equal(ref.previewOnly, true);
  assert.ok(ref.excerpt.length <= 220);
  assert.match(ref.excerpt, /^【原生文字】页面记录。.*… 【视觉识别待核】尾注修正为 23。$/);
  assert.deepEqual(source, original);
  assert.deepEqual(evidencePassages(source).map((p) => p.text), [
    body,
    '尾注修正为 23。',
  ]);
});

test('failed runs, a partial page and an unscanned tail appear together', () => {
  const source = segmentedPdf([
    [3, 'damaged', '文字层残缺。'],
    [3, 'vision', '图中数字。'],
    [4, 'ocr', '识别文字。'],
  ]);
  source.metadata.pdfPartial = true;
  source.metadata.pdfCoverage = {
    failedPages: [12, 2, 1, 7, 6, 5, 11, 9, 2, 10, 13],
    partialPage: 14,
    unscannedPages: { from: 15, to: 30 },
  };
  const ref = sourceReference(source, 3);
  assert.equal(ref.excerpt, '【文字层损坏待核】文字层残缺。 【视觉识别待核】图中数字。');
  assert.match(ref.detail, /第 1–2、5–7、9–13 页解析出错/);
  assert.match(ref.detail, /第 14 页未完整解析/);
  assert.match(ref.detail, /第 15 页起未扫描/);
  assert.match(sourceReference(source, 4).detail, /OCR 待核/);
});

test('a single oversized paragraph always advances without losing characters', () => {
  const text = '负荷预测⚡'.repeat(2000);
  const budget = reportBudget('gpt-5', {}),
    source = {
      content: text,
      metadata: { title: 'PDF', evidenceType: 'excerpt' },
    };
  const parts = partitionOriginal(source, budget, 4000);
  assert.ok(parts.length > 1);
  assert.equal(parts.map((p) => p.content).join(''), text);
  assert.ok(
    parts.every((p) => p.content && evidenceTokens([p], budget) <= 4000),
  );
  assert.throws(
    () => partitionOriginal(source, budget, 0),
    /context exhausted/,
  );
});

test('loading upload handling first leaves web PDF extraction operational in the same process', async (t) => {
  // Reproduce the former conflict between pdf-parse/worker and pdfjs-dist.
  const { registerHooks } = await import('node:module');
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier.startsWith('.') &&
        context.parentURL?.includes('/src/lib/') &&
        !specifier.endsWith('.ts')
      )
        return next(specifier + '.ts', context);
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  await import('../src/lib/uploads/manager.ts');
  const pdf = new jsPDF();
  pdf.text('Grid contracts 2025', 10, 20);
  const result = await extractPdfText(
    new Uint8Array(pdf.output('arraybuffer')),
  );
  assert.match(result.content, /Grid contracts 2025/);
});

test('PDF text keeps page boundaries, skips blank pages and rejects image-only input', async () => {
  const pdf = new jsPDF();
  const bytes = () => new Uint8Array(pdf.output('arraybuffer'));
  await assert.rejects(extractPdfText(bytes()), /OCR/);
  pdf.text('Electricity Market', 10, 20);
  pdf.addPage();
  pdf.addPage();
  pdf.text('PUE 1.25', 10, 20);
  const result = await extractPdfText(bytes());
  assert.equal(result.title, 'Electricity Market');
  assert.match(result.content, /第 1 页\]\nElectricity Market/);
  assert.match(result.content, /第 3 页\]\nPUE 1.25/);
  await assert.rejects(
    downloadSource(
      new URL('http://127.0.0.1/doc.pdf'),
      AbortSignal.timeout(1000),
    ),
    /Private/,
  );
});
