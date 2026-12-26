import { requestError } from '@/lib/agents/search/errors';
import generateSuggestions from '@/lib/agents/suggestions';
import ModelRegistry from '@/lib/models/registry';
import { suggestionRequest } from '@/lib/agents/requests';

export const POST = async (req: Request) => {
  try {
    const parsed = suggestionRequest.safeParse(
      await req.json().catch(() => null),
    );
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

    const suggestions = await generateSuggestions(
      {
        chatHistory: body.chatHistory,
      },
      llm,
    );

    return Response.json({ suggestions }, { status: 200 });
  } catch (error) {
    return requestError(error);
  }
};
