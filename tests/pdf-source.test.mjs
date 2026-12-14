import test from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { splitText, getTokenCount } from '../src/lib/utils/splitText.ts';
import { extractPdfText, readPdfSource } from '../src/lib/pdfSource.ts';

test('a single oversized paragraph always advances without losing characters', () => {
  const text = '负荷预测⚡'.repeat(2000);
  const parts = splitText(text, 4000, 0);
  assert.ok(parts.length > 1);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every((s) => s && getTokenCount(s) <= 4000));
  assert.throws(() => splitText('x', 0));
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
  await assert.rejects(readPdfSource('http://127.0.0.1/doc.pdf'), /Private/);
});
