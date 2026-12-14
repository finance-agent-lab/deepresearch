import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  boundedTask,
  inspect,
  raster,
  recognitionDeadline,
} from './pdfRaster.ts';
import { readableGlyphs } from './native.ts';

export type PdfVision = (input: {
  png: Uint8Array;
  page: number;
  kind: string;
  signal: AbortSignal;
}) => Promise<{ status: string; text?: string }>;

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
type Viewport = ReturnType<PDFPageProxy['getViewport']>;
type Operators = Awaited<ReturnType<PDFPageProxy['getOperatorList']>>;

// Adapt pi-agent's graphics inspector to measure the *displayed* footprint.
// A high-resolution logo can occupy only a few square millimeters on paper.
function graphics(
  { fnArray, argsArray }: Operators,
  viewport: Viewport,
  { OPS, Util }: PdfJs,
) {
  let matrix = viewport.transform;
  const stack: number[][] = [];
  const area = (
    transform: number[],
    bounds: ArrayLike<number> = [0, 0, 1, 1],
  ) => {
    const [a, b, c, d, e, f] = transform;
    const [x0, y0, x1, y1] = [bounds[0], bounds[1], bounds[2], bounds[3]];
    const span = (x: number, y: number, z: number, limit: number) => {
      const first = x * x0 + y * y0 + z;
      const dx = x * (x1 - x0),
        dy = y * (y1 - y0);
      return (
        Math.max(
          0,
          Math.min(limit, first + Math.max(dx, 0) + Math.max(dy, 0)) -
            Math.max(0, first + Math.min(dx, 0) + Math.min(dy, 0)),
        ) / limit
      );
    };
    return span(a, c, e, viewport.width) * span(b, d, f, viewport.height);
  };
  let shapes = 0;
  let coverage = 0;
  let graph = false;
  const images = new Set([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
  ]);
  const filled = new Set([
    OPS.fill,
    OPS.eoFill,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i];
    const args = argsArray[i];
    if (
      op === OPS.save ||
      op === OPS.paintFormXObjectBegin ||
      op === OPS.beginGroup
    ) {
      stack.push(matrix);
      const local =
        op === OPS.paintFormXObjectBegin
          ? args[0]
          : op === OPS.beginGroup
            ? args[0]?.matrix
            : null;
      if (local) matrix = Util.transform(matrix, local);
    } else if (
      op === OPS.restore ||
      op === OPS.paintFormXObjectEnd ||
      op === OPS.endGroup
    ) {
      matrix = stack.pop() ?? viewport.transform;
    } else if (op === OPS.transform) matrix = Util.transform(matrix, args);
    else if (images.has(op) && area(matrix) >= 0.08) return 'image';
    else if (
      op === OPS.paintInlineImageXObjectGroup ||
      op === OPS.paintImageMaskXObjectGroup
    ) {
      const group = op === OPS.paintInlineImageXObjectGroup ? args[1] : args[0];
      for (const entry of group) {
        if (area(Util.transform(matrix, entry.transform)) >= 0.08)
          return 'image';
      }
    } else if (op === OPS.constructPath && args[2]) {
      // PDF.js 5.6 passes [paint operation, [draw commands], bounds].
      // Ignore borders, grid lines and single background fills.
      const size = area(matrix, args[2]);
      if (size < 0.001 || size > 0.85) continue;
      const path = args[1]?.[0];
      const rectangle = path?.length === 13 && path[12] === 4;
      if (filled.has(args[0])) {
        shapes++;
        coverage += size;
      }
      if (
        (filled.has(args[0]) || args[0] === OPS.stroke) &&
        size >= 0.05 &&
        !rectangle &&
        path?.length >= 12
      )
        graph = true;
    }
  }
  if (graph || (shapes >= 3 && coverage >= 0.04)) return 'vector';
}

// Only operators and canvases need the process-wide render slots. Never hold
// scarce canvas capacity while waiting on a remote or offline model.
let active = 0;
const waiting = new Set<() => void>();

function release() {
  const next = waiting.values().next().value;
  if (next) next();
  else active--;
}

async function acquire(signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted();
  if (active < 2) {
    active++;
    return true;
  }
  if (waiting.size >= 16) return false;
  return new Promise((resolve, reject) => {
    const start = () => {
      waiting.delete(start);
      signal.removeEventListener('abort', abort);
      resolve(true);
    };
    const abort = () => {
      waiting.delete(start);
      reject(signal.reason);
    };
    waiting.add(start);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function visionPage(
  pdf: PDFDocumentProxy,
  page: PDFPageProxy,
  native: 'damaged' | 'empty' | 'text',
  vision: PdfVision,
  signal: AbortSignal,
  visionTimeoutMs?: number,
) {
  let deadline = signal;
  let kind = 'inspection';
  let called = false;
  const skip = (status: string) => ({ kind, status, called, text: '' });
  let rendering = false;
  let failure = 'inspection_failed';
  try {
    rendering = await acquire(deadline);
    if (!rendering) return skip('busy');
    deadline.throwIfAborted();
    const api = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const mode = api.AnnotationMode.DISABLE;
    const bounds = page.getViewport({ scale: 1 });
    if (
      ![bounds.width, bounds.height].every((n) => Number.isFinite(n) && n > 0)
    )
      return skip('invalid_size');
    if (native === 'damaged') kind = 'damaged';
    else {
      const visual = graphics(await inspect(page, mode, deadline), bounds, api);
      if (!visual) return;
      kind = native === 'empty' && visual === 'image' ? 'scan' : visual;
    }
    failure = 'render_failed';
    deadline.throwIfAborted();
    const viewport = page.getViewport({
      scale: Math.min(3, 1600 / Math.max(bounds.width, bounds.height)),
    });
    const image = await raster(
      pdf,
      page,
      viewport,
      mode,
      deadline,
      native === 'damaged' ? 'sparse' : 'normal',
    );
    rendering = false;
    release();
    if (!image) return skip('blank');
    if (image.png.byteLength > 6 * 1024 * 1024) return skip('oversized');
    failure = 'callback_failed';
    deadline = recognitionDeadline(signal, visionTimeoutMs);
    called = true;
    const result = await boundedTask(
      () =>
        vision({
          png: image.png,
          page: page.pageNumber,
          kind,
          signal: deadline,
        }),
      deadline,
    );
    deadline.throwIfAborted();
    if (result.status !== 'ok') return skip(result.status);
    const text = result.text?.trim();
    if (!text) return skip('empty');
    if (text.length > 16000) return skip('oversized');
    return { kind, status: 'ok', text: readableGlyphs(text), called };
  } catch {
    return skip(deadline.aborted ? 'timeout' : failure);
  } finally {
    if (rendering) release();
  }
}
