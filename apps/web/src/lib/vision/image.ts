import sharp from 'sharp';

export const maxImageBytes = 12 * 1024 * 1024;

export class InvalidImageError extends Error {}

// Do not let the image library open an arbitrary file type such as SVG or PDF.
// The caller supplies bytes, never a user-controlled path or remote image URL.
export function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
    return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
}

export async function normalizeImage(bytes: Buffer, mime: string) {
  if (bytes.length > maxImageBytes)
    throw new InvalidImageError('单张图片请控制在 12 MiB 以内。');
  if (!mime || imageType(bytes) !== mime)
    throw new InvalidImageError(
      '文件内容和图片格式不匹配，请上传 PNG、JPEG 或 WebP。',
    );
  try {
    const image = sharp(bytes, {
      limitInputPixels: 24_000_000,
      failOn: 'warning',
    });
    const meta = await image.metadata();
    if ((meta.pages ?? 1) !== 1 || Math.max(meta.width, meta.height) > 16384)
      throw new InvalidImageError(
        '请上传单帧静态图片，单边不超过 16384 像素。',
      );
    // Auto-orient, strip EXIF/location metadata, composite transparent charts on white.
    const png = await image
      .autoOrient()
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#fff' })
      .png()
      .toBuffer();
    if (png.length > maxImageBytes)
      throw new InvalidImageError('解码后图片过大，请裁剪到图表区域。');
    return png;
  } catch (error) {
    if (error instanceof InvalidImageError) throw error;
    throw new InvalidImageError(
      '图片无法解码，请确认文件完整且不超过 2400 万像素。',
    );
  }
}
