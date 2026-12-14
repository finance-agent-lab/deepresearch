import type { PdfSummary } from '@vane/pdf';
import type { DBFile } from '../db/schema';
import { pdfNotice } from '../utils/pdfEvidence.ts';

export type UploadedFile = {
  fileName: string;
  fileExtension: string;
  fileId: string;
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

export function restoreChatFile({
  fileId,
  name,
  pdfNote,
  visual,
}: DBFile): UploadedFile {
  return {
    fileId,
    fileName: name,
    fileExtension: name.split('.').pop() ?? '',
    pdfNote,
    visual,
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
        typeof f.fileId !== 'string' ||
        !f.fileId ||
        typeof f.fileName !== 'string',
    )
  )
    throw new Error('未收到有效的附件列表，请重新上传。');

  // Older servers list only successes. A filename can occur more than once.
  const missing = selected.map((file) => file.name);
  for (const file of files) {
    const index = missing.indexOf(file.fileName);
    if (index >= 0) missing.splice(index, 1);
  }
  const failures: string[] = [];
  if (Array.isArray(data.failures)) {
    for (const failure of data.failures) {
      if (
        !failure?.fileName ||
        typeof failure.fileName !== 'string' ||
        typeof failure.message !== 'string'
      )
        continue;
      failures.push(`${failure.fileName}（${failure.message}）`);
      const index = missing.indexOf(failure.fileName);
      if (index >= 0) missing.splice(index, 1);
    }
  }
  const unnamed = Math.max(0, selected.length - files.length - failures.length);
  return { files, failures: failures.concat(missing.slice(0, unnamed)) };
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
