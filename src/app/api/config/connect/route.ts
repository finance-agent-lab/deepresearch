import { z } from 'zod';
import configManager from '@/lib/config';
import { searchError } from '@/lib/agents/search/errors';
import OpenAILLM from '@/lib/models/providers/openai/openaiLLM';
import ModelRegistry from '@/lib/models/registry';

const connection = z.object({
  baseURL: z
    .string()
    .trim()
    .url()
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      );
    })
    .transform((value) =>
      value.replace(/\/+$/, '').replace(/\/chat\/completions$/, ''),
    ),
  chatModel: z.string().trim().min(1).max(200),
  apiKey: z.string().trim().min(1).max(4096),
});

export async function POST(req: Request) {
  if (configManager.isSetupComplete())
    return Response.json(
      { message: '请在设置中管理已有连接。' },
      { status: 409 },
    );
  const result = connection.safeParse(await req.json().catch(() => null));
  if (!result.success)
    return Response.json(
      { message: '请填写 HTTPS 服务地址、模型 ID 和 API Key。' },
      { status: 400 },
    );
  const config = result.data;
  try {
    const llm = new OpenAILLM({ ...config, model: config.chatModel });
    await llm.generateObject({
      schema: z.object({ ok: z.boolean() }),
      messages: [
        {
          role: 'user',
          content: 'Reply with this JSON object only: {"ok":true}',
        },
      ],
    });
    const registry = new ModelRegistry();
    const provider = await registry.addProvider(
      'openai',
      new URL(config.baseURL).hostname,
      config,
    );
    configManager.markSetupComplete();
    return Response.json({
      id: provider.id,
      chat: provider.chatModels[0].key,
      embedding: provider.embeddingModels[0].key,
    });
  } catch (error) {
    return Response.json({ message: searchError(error) }, { status: 502 });
  }
}
