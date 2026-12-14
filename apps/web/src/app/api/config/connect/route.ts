import { z } from 'zod';
import configManager from '@/lib/config';
import { parseOpenAIConfig, ModelConfigError } from '@/lib/config/openai';
import { searchError } from '@/lib/agents/search/errors';
import OpenAILLM from '@/lib/models/providers/openai/openaiLLM';
import ModelRegistry from '@/lib/models/registry';
import { providerError } from '../../providers/validation';

export async function POST(req: Request) {
  if (configManager.isSetupComplete())
    return Response.json(
      { message: '请在设置中管理已有连接。' },
      { status: 409 },
    );
  try {
    const config = parseOpenAIConfig(await req.json().catch(() => null));
    const { apiKey, baseURL, chatModel } = config;
    const llm = new OpenAILLM({ apiKey, baseURL, model: chatModel });
    const response = await llm.generateObject<{ ok: boolean }>({
      schema: z.object({ ok: z.boolean() }),
      messages: [
        {
          role: 'user',
          content: 'Reply with this JSON object only: {"ok":true}',
        },
      ],
    });
    if (response.ok !== true) throw new Error('Chat verification failed');
    if (configManager.isSetupComplete())
      return Response.json(
        { message: '已有可用配置，请刷新页面。' },
        { status: 409 },
      );
    const provider = await new ModelRegistry().addProvider(
      'openai',
      'OpenAI',
      config,
    );
    configManager.markSetupComplete();
    return Response.json({
      id: provider.id,
      chat: chatModel,
    });
  } catch (error) {
    if (error instanceof ModelConfigError) return providerError(error);
    return Response.json({ message: searchError(error) }, { status: 502 });
  }
}
