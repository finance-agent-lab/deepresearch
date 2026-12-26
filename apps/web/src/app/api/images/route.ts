import { requestError } from '@/lib/agents/search/errors';
import searchImages from '@/lib/agents/media/image';
import ModelRegistry from '@/lib/models/registry';
import { mediaRequest } from '@/lib/agents/requests';

export const POST = async (req: Request) => {
  try {
    const parsed = mediaRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success)
      return Response.json(
        { message: 'Invalid request body' },
        { status: 400 },
      );
    const body = parsed.data;
    const registry = new ModelRegistry();

    const llm = await registry.loadChatModel(
      body.chatModel.providerId,
      body.chatModel.key,
    );

    const images = await searchImages(
      {
        chatHistory: body.chatHistory,
        query: body.query,
      },
      llm,
    );

    return Response.json({ images }, { status: 200 });
  } catch (error) {
    return requestError(error);
  }
};
