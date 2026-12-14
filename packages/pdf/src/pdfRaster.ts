// Shared adaptation of pi-agent/parsers/pdf/page-raster.ts. Only the page
// being recognized is rendered. No image files are created on disk.
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

export const maxSide = 2400;

// Waiting for a canvas and rendering use the document budget only. The
// recognizer gets its own time once pixels are ready, within that same budget.
export function recognitionDeadline(signal: AbortSignal, timeoutMs = 180_000) {
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

// Neither getOperatorList nor a caller-provided callback is guaranteed to
// honor cancellation. Release the parser even when a consumer stops replying.
export async function boundedTask<T>(
  work: () => Promise<T>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function inspect(
  page: PDFPageProxy,
  annotationMode: number,
  signal: AbortSignal,
) {
  return boundedTask(() => page.getOperatorList({ annotationMode }), signal);
}

// Some scanned blank sheets still contain one page-sized bitmap.
function hasInk(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  sparse: boolean,
) {
  const pixels = context.getImageData(0, 0, width, height).data;
  const stride = Math.max(1, Math.ceil(Math.max(width, height) / 520));
  const threshold = sparse
    ? 4
    : Math.max(4, ((width * height) / (stride * stride)) * 0.0008);
  let ink = 0;
  for (let y = 0; y < height; y += stride) {
    for (let x = 0; x < width; x += stride) {
      const at = (y * width + x) * 4;
      if (
        pixels[at + 3] > 100 &&
        Math.min(pixels[at], pixels[at + 1], pixels[at + 2]) < 220 &&
        ++ink >= threshold
      )
        return true;
    }
  }
  return false;
}

export async function raster(
  pdf: PDFDocumentProxy,
  page: PDFPageProxy,
  viewport: ReturnType<PDFPageProxy['getViewport']>,
  annotationMode: number,
  signal: AbortSignal,
  checkInk?: 'sparse' | 'normal',
) {
  const width = Math.ceil(viewport.width);
  const height = Math.ceil(viewport.height);
  if (![width, height].every((n) => n > 0 && n <= maxSide)) return;
  const factory = pdf.canvasFactory as {
    create(
      width: number,
      height: number,
    ): {
      canvas: { toBuffer(format: 'image/png'): Uint8Array };
      context: CanvasRenderingContext2D;
    };
    destroy(entry: unknown): void;
  };
  const entry = factory.create(width, height);
  try {
    const task = page.render({
      canvas: null,
      canvasContext: entry.context,
      viewport,
      annotationMode,
      transform: [width / viewport.width, 0, 0, height / viewport.height, 0, 0],
    });
    const cancel = () => task.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await task.promise;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    signal.throwIfAborted();
    if (
      checkInk &&
      !hasInk(entry.context, width, height, checkInk === 'sparse')
    )
      return;
    return { png: entry.canvas.toBuffer('image/png'), width, height };
  } finally {
    factory.destroy(entry);
  }
}
