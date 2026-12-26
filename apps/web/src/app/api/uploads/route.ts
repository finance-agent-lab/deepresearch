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
  // Bound the wire body as well as the decoded files. A streamed request
  // may not declare its length, and multipart fields consume memory too.
  const max = 65 * 1024 * 1024;
  const tooLarge = () =>
    reject('每批文件合计不能超过 64 MiB，请分批上传。', 413);
  if (Number(req.headers.get('Content-Length')) > max) return tooLarge();
  if (!req.body) return reject('请选择要上传的文件。');
  let size = 0;
  const limited = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > max) controller.error(new Error('Upload too large'));
        else controller.enqueue(chunk);
      },
    }),
  );
  const body = await new Response(limited, { headers: req.headers })
    .formData()
    .catch(() => null);
  if (size > max) return tooLarge();
  if (req.signal.aborted) return reject('上传已取消。', 499);
  const files = body?.getAll('files');
  if (
    !body ||
    !files?.length ||
    !files.every((f): f is File => f instanceof File)
  )
    return reject('请选择要上传的文件。');
  if (
    [...body.keys()].some((k) => k !== 'files' && k !== 'vision') ||
    body.getAll('vision').length > 1 ||
    (body.has('vision') && body.get('vision') !== 'true')
  )
    return reject('附件请求只接受文件和视觉识别选项。');
  const { hasImages, supportsVision, error } = inspectBatch(files);
  if (error) return reject(error, 422);
  const consent = body.get('vision') === 'true' && supportsVision;
  const vision = consent ? createVisionReader(12) : undefined;
  if (consent && !vision)
    return reject('服务端尚未配置 OpenAI 官方视觉模型。', 422);
  if (hasImages && !vision)
    return reject('上传图片需要勾选 OpenAI 视觉识别。', 422);
  return withUploadTrace(async () => {
    try {
      const manager = new UploadManager();
      const { storageFailed, ...result } = await manager.processFiles(
        files,
        req.signal,
        vision,
      );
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
          : {
              ...result,
              message: result.failures
                .map((f) => f.fileName + '（' + f.message + '）')
                .join('\n'),
            },
        { status: result.files.length ? 200 : storageFailed ? 500 : 422 },
      );
    } catch (error) {
      if (req.signal.aborted) return reject('上传已取消。', 499);
      return reject('上传处理失败，请检查服务端配置。', 500);
    }
  });
}
