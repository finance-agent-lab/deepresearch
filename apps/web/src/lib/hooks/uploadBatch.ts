import type { PdfSummary } from '@vane/pdf';
import type { DBFile } from '../db/schema';
import { pdfNotice } from '../utils/pdfEvidence.ts';

export type UploadedFile = {
  fileName: string;
  fileExtension: string;
  fileId: string;
  contentId: string;
  pdf?: PdfSummary;
  pdfNote?: string;
  visual?: DBFile['visual'];
};

// Keep the PDF warnings separate from the more specific vision counts.
export function uploadPdfNote({
  pdf,
  visual,
  pdfNote,
}: Pick<UploadedFile, 'pdf' | 'visual' | 'pdfNote'>) {
  return (
    pdfNote ||
    pdfNotice(pdf && visual ? { ...pdf, vision: undefined } : pdf) ||
    undefined
  );
}

const nonempty = (value: unknown) =>
  typeof value === 'string' && !!value.trim();
const count = (value: number) => Number.isSafeInteger(value) && value >= 0;
const validVisual = (value: UploadedFile['visual']) =>
  value === undefined ||
  (!!value && count(value.recognized) && count(value.skipped));
const validSummary = (pdf: PdfSummary | undefined) =>
  pdf === undefined ||
  (!!pdf &&
    count(pdf.totalPages) &&
    count(pdf.readablePages) &&
    pdf.readablePages <= pdf.totalPages &&
    Array.isArray(pdf.damagedPages) &&
    Array.isArray(pdf.emptyPages) &&
    Array.isArray(pdf.errors) &&
    Array.isArray(pdf.ocr) &&
    pdf.ocr.every((row) => typeof row?.status === 'string') &&
    (pdf.vision === undefined ||
      (Array.isArray(pdf.vision) &&
        pdf.vision.every((row) => typeof row?.status === 'string'))));

export function restoreChatFile({
  fileId,
  contentId,
  name,
  pdfNote,
  visual,
}: DBFile): UploadedFile {
  return {
    fileId,
    contentId,
    fileName: name,
    fileExtension: name.split('.').pop() ?? '',
    pdfNote,
    visual,
  };
}

// A malformed attachment must not hide the saved conversation. Recover
// independently valid current records and explicitly report rejected rows.
export function restoreAttachments(rows: unknown) {
  if (!Array.isArray(rows)) return { files: [] as UploadedFile[], rejected: 1 };
  const byId = new Map<string, string>();
  const invalidIds = new Set<string>();
  const valid: UploadedFile[] = [];
  for (const row of rows) {
    if (
      !nonempty(row?.fileId) ||
      !nonempty(row?.contentId) ||
      !nonempty(row?.name) ||
      (row.pdfNote !== undefined && typeof row.pdfNote !== 'string') ||
      !validVisual(row.visual)
    )
      continue;
    const previous = byId.get(row.fileId);
    if (previous && previous !== row.contentId) invalidIds.add(row.fileId);
    byId.set(row.fileId, row.contentId);
    valid.push(restoreChatFile(row));
  }
  const accepted = valid.filter((f) => !invalidIds.has(f.fileId));
  if (new Set(accepted.map((f) => f.contentId)).size > 8)
    return { files: [] as UploadedFile[], rejected: rows.length };
  return {
    files: mergeAttachments([], accepted),
    rejected: rows.length - accepted.length,
  };
}

export const acceptedFiles = '.pdf,.docx,.txt,.png,.jpg,.jpeg,.webp';
const extensions = acceptedFiles.split(',');
const MiB = 1024 * 1024;
const isImage = (file: File) =>
  /\.(png|jpe?g|webp)$/i.test(file.name) ||
  /^image\/(png|jpeg|webp)$/i.test(file.type);

export function inspectBatch(files: File[]) {
  const images = files.filter(isImage);
  const hasImages = images.length > 0;
  const supportsVision =
    hasImages ||
    files.some((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  let error = '';
  if (files.length > 8) error = '每批最多上传 8 个文件，请分批上传。';
  else if (files.some((f) => !f.size)) error = '请移除空文件。';
  else if (
    files.some(
      (f) => !extensions.some((ext) => f.name.toLowerCase().endsWith(ext)),
    )
  )
    error = '请移除不支持的文件格式。';
  else if (images.some((f) => f.size > 12 * MiB))
    error = '单张图片不能超过 12 MiB，请压缩后再上传。';
  else if (files.reduce((sum, f) => sum + f.size, 0) > 64 * MiB)
    error = '每批文件合计不能超过 64 MiB，请分批上传。';
  return { hasImages, supportsVision, error };
}

export function uploadForm(
  files: File[],
  available: boolean,
  consent: boolean,
) {
  const { hasImages, supportsVision, error } = inspectBatch(files);
  if (!files.length || error) throw new Error(error || '请选择文件。');
  const vision = supportsVision && available === true && consent === true;
  if (hasImages && !vision) throw new Error('上传图片需启用视觉识别。');
  const data = new FormData();
  for (const file of files) data.append('files', file);
  if (vision) data.set('vision', 'true');
  return data;
}

export async function uploadResult(response: Response, selected: File[]) {
  const data = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      typeof data?.message === 'string' && data.message
        ? data.message
        : `上传失败（${response.status}）。`,
    );
  const files: UploadedFile[] = data?.files;
  if (
    !Array.isArray(files) ||
    !files.length ||
    files.some(
      (f) =>
        !f ||
        !nonempty(f.fileId) ||
        !nonempty(f.contentId) ||
        !nonempty(f.fileName) ||
        !nonempty(f.fileExtension) ||
        !validVisual(f.visual) ||
        !validSummary(f.pdf),
    )
  )
    throw new Error('未收到有效的附件列表，请重新上传。');

  const remaining = selected.map((file) => file.name);
  const ids = new Set<string>();
  const invalid = () => new Error('附件列表与本次上传不一致，请重新上传。');
  function take(name: string) {
    const index = remaining.indexOf(name);
    if (index < 0) throw invalid();
    remaining.splice(index, 1);
  }
  for (const file of files) {
    if (ids.has(file.fileId)) throw invalid();
    ids.add(file.fileId);
    take(file.fileName);
  }
  if (!Array.isArray(data.failures)) throw invalid();
  const failures: string[] = [];
  for (const failure of data.failures) {
    if (
      typeof failure?.fileName !== 'string' ||
      typeof failure?.message !== 'string' ||
      !failure.message.trim()
    )
      throw invalid();
    take(failure.fileName);
    failures.push(failure.fileName + '（' + failure.message + '）');
  }
  if (remaining.length) throw invalid();
  return { files, failures };
}

export function attachmentSelection(
  current: UploadedFile[],
  added: UploadedFile[],
) {
  const unique = new Map<string, UploadedFile>();
  const seen = new Map<string, string>();
  for (const file of [...current, ...added]) {
    if (!nonempty(file.fileId) || !nonempty(file.contentId))
      throw new Error('附件缺少原件标识，请重新上传。');
    const prior = seen.get(file.fileId);
    if (prior && prior !== file.contentId)
      throw new Error('同一附件标识对应多个版本，请重新上传。');
    seen.set(file.fileId, file.contentId);
    if (!unique.has(file.contentId)) unique.set(file.contentId, file);
  }
  const files = [...unique.values()];
  return { files, excess: Math.max(0, files.length - 8) };
}

export function mergeAttachments(
  current: UploadedFile[],
  added: UploadedFile[],
) {
  const selection = attachmentSelection(current, added);
  if (selection.excess)
    throw new Error('每次研究最多选择 8 个不同附件，请先移除部分附件。');
  return selection.files;
}

export function visualNotice(visual?: UploadedFile['visual']) {
  if (!visual) return '';
  const { recognized, skipped } = visual;
  return [
    recognized > 0
      ? `视觉识别 ${recognized} 项，待核对原件`
      : '未获得视觉识别结果',
    skipped > 0 && `跳过 ${skipped} 项`,
  ]
    .filter(Boolean)
    .join(' · ');
}
