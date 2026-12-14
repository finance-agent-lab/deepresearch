// Synthetic, labelled data for repeatable extraction checks. No private files.
import { createCanvas } from '@napi-rs/canvas';
import { jsPDF } from 'jspdf';

export function labeledChart() {
  const c = createCanvas(1040, 630);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, c.width, c.height);
  function label(text, x, y, size = 29) {
    ctx.fillStyle = '#122342';
    ctx.font = size + 'px "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
    ctx.fillText(text, x, y);
  }
  label('2025  电力需求 / Electricity demand (TWh)', 56, 58, 39);
  const series = [
    ['North', '#006b65', [12.5, 21.7, 18.1]],
    ['South', '#bc6100', [9.2, 13.4, 16.8]],
  ];
  for (const [s, [name, color, values]] of series.entries()) {
    const x = 310 + s * 220;
    ctx.fillStyle = color;
    ctx.fillRect(x, 94, 40, 28);
    label(name, x + 54, 119);
    for (const [i, value] of values.entries()) {
      const left = 113 + i * 302 + s * 95;
      ctx.fillStyle = color;
      ctx.fillRect(left, 526 - value * 16, 86, value * 16);
      label(String(value), left + 12, 514 - value * 16);
      if (!s) label('Q' + (i + 1), left + 68, 572, 31);
    }
  }
  label('Source: test fixture.  Q4 not published.', 63, 613, 22);
  return c.toBuffer('image/png');
}

export function scanImage() {
  const c = createCanvas(1200, 540);
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#151d2e';
  ctx.font = '42px "Hiragino Sans GB", "Noto Sans CJK SC", sans-serif';
  for (const [i, line] of [
    '储能设备交付记录  /  Dispatch log',
    'Batch     Date              Capacity       Change',
    'A-317     2025-06         48.75 MWh     -3.2%',
    'B-080     2025-07         51.20 MWh     +5.0%',
    '注：仅含已交付设备，未交付部分不计入。',
  ].entries())
    ctx.fillText(line, 42, 80 + i * 96);
  return c.toBuffer('image/png');
}

export function mixedDocument() {
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  pdf.text('Native record: 2025 contracted capacity was 72.45 MWh.', 38, 60);
  pdf.addImage(labeledChart(), 'PNG', 25, 100, 540, 327);
  pdf.addPage();
  pdf.addImage(scanImage(), 'PNG', 28, 90, 535, 241);
  pdf.addPage();
  pdf.text('Native appendix: 2024 delivered capacity was 38.66 MWh.', 38, 60);
  return Buffer.from(pdf.output('arraybuffer'));
}

export function unlabeledChart() {
  const canvas = createCanvas(900, 500);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 900, 500);
  ctx.fillStyle = '#122342';
  ctx.font = '32px sans-serif';
  ctx.fillText('Utilization trend by site', 50, 64);
  for (const [i, site] of ['Alpha', 'Beta', 'Gamma'].entries()) {
    ctx.fillStyle = '#307f71';
    const height = [140, 288, 196][i];
    ctx.fillRect(105 + i * 260, 400 - height, 150, height);
    ctx.fillStyle = '#122342';
    ctx.fillText(site, 115 + i * 260, 452);
  }
  return canvas.toBuffer('image/png');
}
