import UploadManager from '@/lib/uploads/manager';
import { inspectBatch } from '@/lib/hooks/uploadBatch';
import { createVisionReader, visionModel } from '@/lib/vision/reader';
import { withUploadTrace, traceEvent } from '@/lib/trace';

export function GET() {
  return Response.json(
    { vision: !!visionModel() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

const reject = (message: string, status = 400) =>
  Response.json({ message }, { status });

export async function POST(req: Request) {
  if (Number(req.headers.get('Content-Length')) > 65 * 1024 * 1024)
    return reject('每批文件合计不能超过 64 MiB，请分批上传。', 413);
  const body = await req.formData().catch(() => null);
  const files = body?.getAll('files');
  if (
    !body ||
    !files?.length ||
    !files.every((f): f is File => f instanceof File)
  )
    return reject('请选择要上传的文件。');
  const { hasImages, supportsVision, error } = inspectBatch(files);
  if (error) return reject(error, 422);
  const consent = body.get('vision') === 'true' && supportsVision;
  const vision = consent ? createVisionReader(12) : undefined;
  if (consent && !vision)
    return reject('服务端尚未配置 OpenAI 官方视觉模型。', 422);
  if (hasImages && !vision)
    return reject('上传图片需要勾选 OpenAI 视觉识别。', 422);
  if (
    body.has('embedding_model_key') ||
    body.has('embedding_model_provider_id')
  )
    return reject('附件使用全文索引，请移除向量模型参数。');
  return withUploadTrace(async () => {
    try {
      const manager = new UploadManager();
      const result = await manager.processFiles(files, req.signal, vision);
      traceEvent('upload.complete', {
        failed: result.failures.length,
        processed: result.files.map(({ fileId, visual, pdf }) => ({
          fileId,
          visual,
          pages: pdf?.vision,
        })),
      });
      return Response.json(
        result.files.length
          ? result
          : { ...result, message: result.failures[0].message },
        { status: result.files.length ? 200 : 422 },
      );
    } catch (error) {
      if (req.signal.aborted) return reject('上传已取消。', 499);
      return reject('上传处理失败，请检查服务端配置。', 500);
    }
  });
}
