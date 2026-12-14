import { z } from 'zod';
import { ModelConfigError } from '@/lib/config/openai';

export const connectionBody = z.strictObject({
  name: z.string(),
  config: z.record(z.string(), z.unknown()),
});
export const modelBody = z.strictObject({
  key: z.string(),
  type: z.literal('chat'),
});

// Upstream responses and rejected fields may contain secrets.
export function providerError(error: unknown) {
  if (error instanceof ModelConfigError)
    return Response.json({ message: error.message }, { status: 400 });
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return Response.json(
      { message: '请检查 OpenAI 配置参数。' },
      { status: 400 },
    );
  return Response.json(
    { message: '无法读取或保存 OpenAI 配置。' },
    { status: 500 },
  );
}
