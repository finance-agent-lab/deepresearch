import { timeouts } from '../config/timeouts.ts';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  indexPassages,
  readPassages,
  type Passage as StoredChunk,
} from '../retrieval/indexFile.ts';
import { splitText } from '../utils/splitText.ts';
import {
  hasPdfHeader,
  pdfErrorReason,
  parsePdf,
  pdfMethodLabel,
} from '@vane/pdf';
import officeParser from 'officeparser';

import { InvalidImageError, normalizeImage } from '../vision/image.ts';
import { failedPdfSummary, pdfVisionFailure } from '../vision/pdf.ts';
import type { VisionReader } from '../vision/reader';
import type { UploadedFile } from '../hooks/uploadBatch';

type RecordedFile = Pick<UploadedFile, 'pdf' | 'visual'> & {
  id: string;
  name: string;
  filePath: string;
  contentPath: string;
  uploadedAt: string;
};
type Extracted = Pick<UploadedFile, 'pdf' | 'visual'> & {
  chunks: StoredChunk[];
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

function split(content: string, page?: number, label = ''): StoredChunk[] {
  return splitText(content, 512, 128)
    .filter((t) => t.trim())
    .map((text) => ({
      content: label ? label + '\n' + text : text,
      page,
      method: label === '[视觉识别 待核]' ? 'vision' : undefined,
    }));
}

async function extract(
  buffer: Buffer,
  file: File,
  signal: AbortSignal,
  vision?: VisionReader,
): Promise<Extracted> {
  const extension = path.extname(file.name).toLowerCase();
  if (
    extension === '.pdf' ||
    file.type === 'application/pdf' ||
    hasPdfHeader(buffer)
  ) {
    const limits = timeouts();
    const { pages, summary } = await parsePdf(buffer, {
      timeoutMs: limits.uploadPdf,
      visionTimeoutMs: limits.vision,
      profile: 'upload',
      signal,
      vision,
      ocr: false,
    });
    const failed = pdfVisionFailure(summary);
    if (failed) throw new UnreadableUploadError(visionError(failed));
    const chunks = pages.flatMap(({ number, text, rows, method, visual }) => [
      ...split(text, number, pdfMethodLabel(method)),
      ...(rows.length ? split(rows.join('\n'), number) : []),
      ...(visual ? split(visual, number, '[视觉识别 待核]') : []),
    ]);
    const entries = summary.vision?.filter((v) => v.status !== 'blank') ?? [];
    const recognized = entries.filter((v) => v.status === 'ok').length;
    return {
      chunks,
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
      chunks: split(result.text, undefined, '[视觉识别 待核]'),
      visual: { recognized: 1, skipped: 0 },
    };
  }
  if (extension === '.txt' && !buffer.includes(0))
    return { chunks: split(buffer.toString('utf8')) };
  if (extension === '.docx' && buffer.toString('ascii', 0, 2) === 'PK')
    return { chunks: split((await officeParser.parseOffice(buffer)).toText()) };
  throw new UnreadableUploadError('文件格式不支持或不匹配。');
}

class UploadManager {
  static uploadsDir = path.join(
    process.env.DATA_DIR || process.cwd(),
    'data',
    'uploads',
  );
  static uploadedFilesRecordPath = path.join(
    this.uploadsDir,
    'uploaded_files.json',
  );

  constructor() {
    fs.mkdirSync(UploadManager.uploadsDir, { recursive: true });
  }

  private static getRecordedFiles(): RecordedFile[] {
    if (!fs.existsSync(this.uploadedFilesRecordPath)) return [];
    const data = fs.readFileSync(this.uploadedFilesRecordPath, 'utf8');
    return JSON.parse(data).files;
  }

  private static addNewRecordedFile(record: RecordedFile) {
    const files = this.getRecordedFiles();
    files.push(record);
    fs.writeFileSync(
      this.uploadedFilesRecordPath,
      JSON.stringify({ files }, null, 2),
      { mode: 0o600 },
    );
  }

  static getFile(fileId: string): RecordedFile | null {
    return this.getRecordedFiles().find((file) => file?.id === fileId) ?? null;
  }

  static getFileChunks(
    fileId: string,
    file = this.getFile(fileId),
  ): StoredChunk[] {
    if (!file) return [];
    try {
      if (!file.contentPath.endsWith('.json'))
        return readPassages(file.contentPath);
      const data = JSON.parse(fs.readFileSync(file.contentPath, 'utf8'));
      return Array.isArray(data?.chunks) ? data.chunks : [];
    } catch {
      return [];
    }
  }

  async processFiles(
    files: File[],
    signal: AbortSignal,
    vision?: VisionReader,
  ) {
    const processed: UploadedFile[] = [];
    const failures: { fileName: string; message: string }[] = [];
    for (const file of files) {
      signal.throwIfAborted();
      const fileId = crypto.randomBytes(16).toString('hex');
      const extension = path
        .extname(file.name)
        .slice(1)
        .replace(/[^a-z0-9]/gi, '')
        .slice(0, 12);
      const stem = path.join(
        UploadManager.uploadsDir,
        crypto.randomBytes(16).toString('hex'),
      );
      const filePath = stem + '.' + extension;
      const contentPath = stem + '.fts5.sqlite';
      try {
        const buffer = Buffer.from(await file.arrayBuffer());
        const { chunks, pdf, visual } = await extract(
          buffer,
          file,
          signal,
          vision,
        );
        signal.throwIfAborted();
        indexPassages(contentPath, chunks);
        signal.throwIfAborted();
        fs.writeFileSync(filePath, buffer, { flag: 'wx', mode: 0o600 });
        UploadManager.addNewRecordedFile({
          id: fileId,
          name: file.name,
          filePath,
          contentPath,
          uploadedAt: new Date().toISOString(),
          pdf,
          visual,
        });
        processed.push({
          fileId,
          fileName: file.name,
          fileExtension: extension,
          pdf,
          visual,
        });
      } catch (error) {
        fs.rmSync(contentPath, { force: true });
        fs.rmSync(filePath, { force: true });
        signal.throwIfAborted();
        failures.push({
          fileName: file.name,
          message: uploadError(error, !!vision),
        });
        console.warn(
          'Skipped unreadable upload',
          fileId,
          pdfErrorReason(error),
        );
      }
    }
    return { files: processed, failures };
  }
}

export default UploadManager;
