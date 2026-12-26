import { timeouts } from '../config/timeouts.ts';
import path from 'node:path';
import crypto from 'node:crypto';
import { saveUpload, uploadedFiles, type Passage } from './archive.ts';
import { hasPdfHeader, pdfErrorReason, parsePdf } from '@vane/pdf';
import { pdfPassages } from './pdf.ts';
import officeParser from 'officeparser';

import { InvalidImageError, normalizeImage } from '../vision/image.ts';
import { failedPdfSummary, pdfVisionFailure } from '../vision/pdf.ts';
import type { VisionReader } from '../vision/reader';
import type { UploadedFile } from '../hooks/uploadBatch';

type Extracted = Pick<UploadedFile, 'pdf' | 'visual'> & {
  originals: Passage[];
};

class UnreadableUploadError extends Error {}

function visionError(status?: string) {
  switch (status) {
    case 'http_401':
    case 'http_403':
      return 'OpenAI 视觉识别未获授权，请检查密钥及模型权限。';
    case 'http_400':
    case 'http_404':
      return '请检查 OpenAI 视觉模型 ID 和图像输入支持。';
    case 'http_429':
      return 'OpenAI 视觉识别限流或额度不足，请稍后再试。';
    case 'busy':
      return '视觉识别服务繁忙，请稍后重试。';
    case 'timeout':
      return '视觉识别超时，请裁剪图片或分批上传。';
    case 'budget':
    case 'limit':
      return '已达本批视觉识别上限，请分批上传。';
    case 'unreadable':
    case 'blank':
    case undefined:
      return '没有识别到清晰的文字或图表，请检查原件。';
    default:
      return '视觉识别没有返回完整有效的内容，请稍后重试。';
  }
}

function uploadError(error: unknown, requested: boolean) {
  if (
    error instanceof InvalidImageError ||
    error instanceof UnreadableUploadError
  )
    return error.message;
  const summary = requested ? failedPdfSummary(error) : undefined;
  const failed = pdfVisionFailure(summary);
  if (failed) return visionError(failed);
  if (error instanceof Error && error.name === 'TimeoutError')
    return 'PDF 解析超时，请检查文件或延长 VANE_UPLOAD_PDF_TIMEOUT_MS。';
  const detail = pdfErrorReason(error);
  if (detail === 'PdfResourceLimit')
    return 'PDF 解码超出安全内存预算，请分卷上传。';
  if (detail === 'PasswordException')
    return '文件受密码保护，请上传解锁后的 PDF。';
  if (detail.includes('OCR required')) {
    if (requested) {
      return visionError(
        summary?.vision?.find((v) => v.status !== 'blank')?.status,
      );
    }
    return '未读到文字层。请勾选 OpenAI 视觉识别或上传可选择文字的 PDF。';
  }
  return '未提取到可用内容，请检查文件格式和文件是否损坏。';
}

async function extract(
  buffer: Buffer,
  file: File,
  signal: AbortSignal,
  vision?: VisionReader,
): Promise<Extracted> {
  const extension = path.extname(file.name).toLowerCase();
  // Vision consent applies to the images and PDFs shown in the picker.
  // A differently labelled file cannot inherit it from another upload.
  if (
    extension !== '.pdf' &&
    (file.type === 'application/pdf' || hasPdfHeader(buffer))
  )
    throw new UnreadableUploadError(
      '检测到 PDF 内容，请用正确的 .pdf 扩展名上传。',
    );
  if (extension === '.pdf') {
    const limits = timeouts();
    const { pages, summary } = await parsePdf(buffer, {
      timeoutMs: limits.uploadPdf,
      visionTimeoutMs: limits.vision,
      profile: 'upload',
      nativeOnly: true,
      resumeNativeTimeout: true,
      signal,
      vision,
      ocr: false,
    });
    const failed = pdfVisionFailure(summary);
    if (failed) throw new UnreadableUploadError(visionError(failed));
    const entries = summary.vision?.filter((v) => v.status !== 'blank') ?? [];
    const recognized = entries.filter((v) => v.status === 'ok').length;
    return {
      originals: pdfPassages(pages),
      pdf: summary,
      visual: entries.length
        ? { recognized, skipped: entries.length - recognized }
        : undefined,
    };
  }
  if (
    /^\.(?:jpe?g|webp|png)$/.test(extension) ||
    file.type.startsWith('image/')
  ) {
    if (!vision)
      throw new UnreadableUploadError('上传图片需要勾选 OpenAI 视觉识别。');
    const mime = 'image/' + extension.slice(1).replace(/^jpg$/, 'jpeg');
    if (
      file.type &&
      file.type !== 'application/octet-stream' &&
      file.type !== mime
    )
      throw new InvalidImageError('图片扩展名与格式不匹配。');
    const png = await normalizeImage(buffer, mime);
    const result = await vision({ png, kind: 'upload', signal });
    if (result.status !== 'ok' || !result.text)
      throw new UnreadableUploadError(visionError(result.status));
    return {
      originals: [{ content: result.text, method: 'vision' }],
      visual: { recognized: 1, skipped: 0 },
    };
  }
  if (extension === '.txt' && !buffer.includes(0)) {
    let content: string;
    try {
      content = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(buffer);
    } catch {
      throw new UnreadableUploadError('文本编码无效，请转换为 UTF-8 后上传。');
    }
    return { originals: [{ content }] };
  }
  if (extension === '.docx' && buffer.toString('ascii', 0, 2) === 'PK') {
    const content = (await officeParser.parseOffice(buffer)).toText();
    return { originals: [{ content }] };
  }
  throw new UnreadableUploadError('文件格式不支持或不匹配。');
}

class UploadManager {
  static uploadsDir = path.join(
    process.env.DATA_DIR || process.cwd(),
    'data',
    'uploads',
  );
  static getFiles(fileIds: string[]) {
    return uploadedFiles(this.uploadsDir, fileIds);
  }

  async processFiles(
    files: File[],
    signal: AbortSignal,
    vision?: VisionReader,
  ) {
    const processed: UploadedFile[] = [];
    const failures: { fileName: string; message: string }[] = [];
    let storageFailed = false;
    for (const file of files) {
      signal.throwIfAborted();
      const fileId = crypto.randomBytes(16).toString('hex');
      const extension = path
        .extname(file.name)
        .slice(1)
        .replace(/[^a-z0-9]/gi, '')
        .slice(0, 12);
      let writing = false;
      try {
        const buffer = Buffer.from(await file.arrayBuffer());
        const { originals, pdf, visual } = await extract(
          buffer,
          file,
          signal,
          vision,
        );
        signal.throwIfAborted();
        if (!originals.length || originals.some((row) => !row.content.trim()))
          throw new UnreadableUploadError('文件中没有可读取的文字。');
        writing = true;
        const contentId = saveUpload(
          UploadManager.uploadsDir,
          {
            id: fileId,
            name: file.name,
            uploadedAt: new Date().toISOString(),
            pdf,
            visual,
          },
          buffer,
          originals,
        );
        processed.push({
          fileId,
          contentId,
          fileName: file.name,
          fileExtension: extension,
          pdf,
          visual,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (writing) storageFailed = true;
        failures.push({
          fileName: file.name,
          message: writing
            ? '服务器未能保存附件，请检查存储空间、权限和附件库。'
            : uploadError(error, !!vision),
        });
        console.warn(
          writing ? 'Failed to save upload' : 'Skipped unreadable upload',
          fileId,
          pdfErrorReason(error),
        );
      }
    }
    return { files: processed, failures, storageFailed };
  }
}

export default UploadManager;
