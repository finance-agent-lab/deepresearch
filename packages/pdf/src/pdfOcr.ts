// Local-only adaptation of pi-agent/packages/common/document-engine/src/
// parsers/{local-tesseract,pdf/page-raster}.ts and writing/pdf-ocr.ts.
// The caller selects missing/damaged text layers and owns PDF/page cleanup.
import childProcess from 'node:child_process';
import { delimiter, isAbsolute } from 'node:path';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

import { raster, inspect, maxSide, recognitionDeadline } from './pdfRaster.ts';
const languages = new WeakMap<PDFDocumentProxy, string>();
let active = 0;

function tesseract(signal: AbortSignal, language?: string, png?: Uint8Array) {
  signal.throwIfAborted();
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PATH: (process.env.PATH ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .join(delimiter),
    OMP_THREAD_LIMIT: '1',
  };
  if (!env.PATH) throw new Error('No absolute Tesseract search path');
  if (process.env.TESSDATA_PREFIX && isAbsolute(process.env.TESSDATA_PREFIX))
    env.TESSDATA_PREFIX = process.env.TESSDATA_PREFIX;
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;

  // No shell, user-controlled flags, file paths or inherited provider credentials.
  const args = language
    ? ['stdin', 'stdout', '-l', language, 'tsv']
    : ['--list-langs'];
  return new Promise<string>((resolve, reject) => {
    const child = childProcess.execFile(
      'tesseract',
      args,
      {
        env,
        signal,
        windowsHide: true,
        shell: false,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE') reject(error);
    });
    child.stdin?.end(png);
  });
}

// Only accept complete, in-bounds word records. Preserve Tesseract's line
// order and join adjacent Han characters without joining numeric columns.
function words(tsv: string, width: number, height: number) {
  let text = '';
  let lastLine = '';
  let previousWord = '';
  for (const row of tsv.split(/\r?\n/)) {
    const [level, , block, paragraph, line, , x, y, w, h, score, ...parts] =
      row.split('\t');
    if (level !== '5') continue;
    const word = parts.join(' ').trim();
    if (!word) continue;
    const [left, top, dx, dy] = [x, y, w, h].map(Number);
    if (
      ![left, top, dx, dy].every(Number.isSafeInteger) ||
      left < 0 ||
      top < 0 ||
      dx <= 0 ||
      dy <= 0 ||
      left + dx > width ||
      top + dy > height ||
      !score ||
      !Number.isFinite(+score) ||
      +score < 0 ||
      +score > 100
    )
      throw new Error('Invalid OCR word');
    const key = [block, paragraph, line].join('/');
    if (text) {
      if (key !== lastLine) text += '\n';
      else if (!(
        /\p{Script=Han}$/u.test(previousWord) && /^\p{Script=Han}/u.test(word)
      ))
        text += ' ';
    }
    text += word;
    if (text.length > 64000) throw new Error('Oversized OCR output');
    lastLine = key;
    previousWord = word;
  }
  return text;
}

export async function recognizePdfPage(
  pdf: PDFDocumentProxy,
  page: PDFPageProxy,
  signal: AbortSignal,
  visionTimeoutMs?: number,
): Promise<{ text: string; status: string }> {
  const skip = (status: string) => ({ text: '', status });
  if (active >= 2) return skip('busy');
  active++;
  let deadline = signal;
  let failure = 'render_failed';
  try {
    deadline.throwIfAborted();
    const { width, height } = page.getViewport({ scale: 1 });
    if (![width, height].every((n) => Number.isFinite(n) && n > 0))
      return skip('invalid_size');
    const viewport = page.getViewport({
      scale: Math.min(3, maxSide / Math.max(width, height)),
    });
    const { AnnotationMode, OPS } =
      await import('pdfjs-dist/legacy/build/pdf.mjs');
    const annotationMode = AnnotationMode.DISABLE;
    deadline.throwIfAborted();
    const { fnArray, argsArray } = await inspect(
      page,
      annotationMode,
      deadline,
    );
    const painted = new Set([
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageXObjectRepeat,
      OPS.paintInlineImageXObjectGroup,
      OPS.paintImageMaskXObject,
      OPS.paintImageMaskXObjectGroup,
      OPS.paintImageMaskXObjectRepeat,
      OPS.showText,
      OPS.showSpacedText,
      OPS.nextLineShowText,
      OPS.nextLineSetSpacingShowText,
      OPS.fill,
      OPS.eoFill,
      OPS.stroke,
      OPS.fillStroke,
      OPS.eoFillStroke,
      OPS.closeStroke,
      OPS.closeFillStroke,
      OPS.closeEOFillStroke,
      OPS.shadingFill,
    ]);
    if (
      !fnArray.some((op, i) =>
        painted.has(op === OPS.constructPath ? argsArray[i]?.[0] : op),
      )
    )
      return skip('blank');

    let language = languages.get(pdf);
    if (language === undefined) {
      failure = 'unavailable';
      deadline = recognitionDeadline(signal, visionTimeoutMs);
      const installed = (await tesseract(deadline))
        .split(/\r?\n/)
        .map((s) => s.trim());
      language = ['chi_sim', 'eng']
        .filter((l) => installed.includes(l))
        .join('+');
      languages.set(pdf, language);
    }
    if (!language) return skip('missing_language');
    failure = 'render_failed';
    deadline = signal;
    deadline.throwIfAborted();
    const image = await raster(pdf, page, viewport, annotationMode, deadline);
    if (!image) return skip('invalid_size');
    failure = 'ocr_failed';
    deadline = recognitionDeadline(signal, visionTimeoutMs);
    const result = await tesseract(deadline, language, image.png);
    deadline.throwIfAborted();
    const text = words(result, image.width, image.height);
    return text ? { text, status: 'ok' } : skip('empty');
  } catch (error) {
    if (deadline.aborted)
      return skip(
        deadline.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted',
      );
    if ((error as { killed?: boolean })?.killed) return skip('timeout');
    return skip(failure);
  } finally {
    active--;
  }
}
