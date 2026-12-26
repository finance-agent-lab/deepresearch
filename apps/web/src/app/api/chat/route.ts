import { resolveResearchMode } from '@/lib/hooks/researchMode';
import { withTrace, traceEvent } from '@/lib/trace';
import { z } from 'zod';
import ModelRegistry from '@/lib/models/registry';
import { researchQuestion, researchRequest } from '@/lib/agents/requests';
import SearchAgent from '@/lib/agents/search';
import SessionManager from '@/lib/session';
import { SearchSources } from '@/lib/agents/search/types';
import db from '@/lib/db';
import { beginTurn, TurnConflict } from '@/lib/db/chatTurns';
import { searchError, requestError } from '@/lib/agents/search/errors';
import { chatFiles } from '@/lib/db/saveChat';
import { ModelConfigError } from '@/lib/config/openai';
import UploadManager from '@/lib/uploads/manager';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const messageSchema = z.strictObject({
  replace: z
    .strictObject({ target: z.string().min(1), tail: z.string().min(1) })
    .optional(),
  messageId: z.string().min(1, 'Message ID is required'),
  chatId: z.string().min(1, 'Chat ID is required'),
  content: researchQuestion,
});

const bodySchema = researchRequest.extend({
  message: messageSchema,
  sources: researchRequest.shape.sources.default([]),
  files: z.array(z.string().min(1)).max(8).default([]),
});

export const POST = async (req: Request) => {
  let active: SessionManager | undefined;
  try {
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success)
      return Response.json(
        {
          message: 'Invalid request body',
          error: parsed.error.issues.map(({ path, message }) => ({
            path: path.join('.'),
            message,
          })),
        },
        { status: 400 },
      );
    const body = parsed.data;
    const { message } = body;
    const session = SessionManager.createSession();
    active = session;
    return await withTrace('chat', body, session, async () => {
      const registry = new ModelRegistry();

      const llm = await registry.loadChatModel(
        body.chatModel.providerId,
        body.chatModel.key,
      );
      const selection = UploadManager.getFiles(body.files);
      if (body.files.some((id) => !selection.has(id)))
        throw new ModelConfigError(
          searchError(new Error('Unreadable attachment')),
        );
      const mode = resolveResearchMode(body);
      const turn = beginTurn(
        db,
        session,
        message,
        mode.deepResearch ? 'deepResearch' : mode.mode,
        {
          sources: body.sources,
          files: chatFiles(body.files, (id) => selection.get(id) ?? null),
        },
      );
      const agent = new SearchAgent();
      const response = session.chatResponse(req.signal, req.headers);
      agent
        .searchAsync(
          session,
          {
            onReportProgress: (progress) => session.reportProgress(progress),
            chatHistory: body.history,
            followUp: message.content,
            chatId: body.message.chatId,
            messageId: body.message.messageId,
            config: {
              llm,
              modelKey: JSON.stringify([
                body.chatModel.providerId,
                body.chatModel.key,
              ]),
              sources: body.sources as SearchSources[],
              ...mode,
              fileIds: body.files,
              systemInstructions: body.systemInstructions || 'None',
            },
          },
          turn,
        )
        .catch((error) => {
          traceEvent('agent.error', error);
          const detail = searchError(error);
          try {
            turn.fail(detail);
          } catch {
            console.error('Failed to update the message status.');
          }
          session.emit('error', { data: detail });
        });
      return response;
    });
  } catch (error) {
    if (active) SessionManager.discard(active.id);
    if (error instanceof TurnConflict)
      return Response.json({ message: error.message }, { status: 409 });
    return requestError(error);
  }
};
