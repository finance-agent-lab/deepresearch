import { resolveResearchMode } from '@/lib/hooks/researchMode';
import { withTrace, traceEvent } from '@/lib/trace';
import { z } from 'zod';
import ModelRegistry from '@/lib/models/registry';
import { ModelWithProvider } from '@/lib/models/types';
import SearchAgent from '@/lib/agents/search';
import SessionManager from '@/lib/session';
import { ChatTurnMessage } from '@/lib/types';
import { SearchSources } from '@/lib/agents/search/types';
import db from '@/lib/db';
import { eq } from 'drizzle-orm';
import { searchError, requestError } from '@/lib/agents/search/errors';
import { messages } from '@/lib/db/schema';
import { saveChat } from '@/lib/db/saveChat';
import { ModelConfigError } from '@/lib/config/openai';
import UploadManager from '@/lib/uploads/manager';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const messageSchema = z.object({
  messageId: z.string().min(1, 'Message ID is required'),
  chatId: z.string().min(1, 'Chat ID is required'),
  content: z.string().trim().min(1, 'Message content is required'),
});

const chatModelSchema: z.ZodType<ModelWithProvider> = z.object({
  providerId: z.string({ message: 'Chat model provider id must be provided' }),
  key: z.string({ message: 'Chat model key must be provided' }),
});

const bodySchema = z.object({
  message: messageSchema,
  deepResearch: z.boolean().optional(),
  optimizationMode: z
    .enum(['speed', 'balanced', 'quality'], {
      message: 'Optimization mode must be one of: speed, balanced, quality',
    })
    .optional(),
  sources: z
    .array(z.enum(['web', 'academic', 'discussions']))
    .optional()
    .default([]),
  history: z
    .array(z.tuple([z.enum(['human', 'user', 'assistant']), z.string()]))
    .optional()
    .default([]),
  files: z.array(z.string().min(1)).max(8).optional().default([]),
  chatModel: chatModelSchema,
  embeddingModel: z.never().optional(),
  systemInstructions: z.string().nullable().optional().default(''),
});

type Body = z.infer<typeof bodySchema>;

const safeValidateBody = (data: unknown) => {
  const result = bodySchema.safeParse(data);

  if (!result.success) {
    return {
      success: false,
      error: result.error.issues.map((e: any) => ({
        path: e.path.join('.'),
        message: e.message,
      })),
    };
  }

  return {
    success: true,
    data: result.data,
  };
};

export const POST = async (req: Request) => {
  try {
    const reqBody = await req.json().catch(() => null);

    const parseBody = safeValidateBody(reqBody);

    if (!parseBody.success) {
      return Response.json(
        { message: 'Invalid request body', error: parseBody.error },
        { status: 400 },
      );
    }

    const body = parseBody.data as Body;
    const { message } = body;

    if (message.content === '') {
      return Response.json(
        {
          message: 'Please provide a message to process',
        },
        { status: 400 },
      );
    }

    const session = SessionManager.createSession();
    return await withTrace('chat', body, session, async () => {
      const registry = new ModelRegistry();

      const llm = await registry.loadChatModel(
        body.chatModel.providerId,
        body.chatModel.key,
      );
      const history: ChatTurnMessage[] = body.history.map((msg) => {
        if (msg[0] === 'human' || msg[0] === 'user') {
          return {
            role: 'user',
            content: msg[1],
          };
        } else {
          return {
            role: 'assistant',
            content: msg[1],
          };
        }
      });

      for (const fileId of new Set(body.files)) {
        const file = UploadManager.getFile(fileId);
        if (!file)
          throw new ModelConfigError(
            searchError(new Error('Unreadable upload index')),
          );
      }
      saveChat(
        db,
        {
          id: message.chatId,
          title: message.content,
          sources: body.sources,
          fileIds: body.files,
        },
        (id) => UploadManager.getFile(id),
      );

      const agent = new SearchAgent();

      const responseStream = new TransformStream();
      const writer = responseStream.writable.getWriter();
      const encoder = new TextEncoder();

      // A browser can close the tab while the agent is still saving its reply.
      const write = (chunk: Uint8Array) => writer.write(chunk).catch(() => {});
      const close = () => writer.close().catch(() => {});
      const disconnect = session.subscribeStream((event: string, data: any) => {
        if (event === 'data') {
          if (data.type === 'block') {
            write(
              encoder.encode(
                JSON.stringify({
                  type: 'block',
                  block: data.block,
                }) + '\n',
              ),
            );
          } else if (data.type === 'updateBlock') {
            write(
              encoder.encode(
                JSON.stringify({
                  type: 'updateBlock',
                  blockId: data.blockId,
                  patch: data.patch,
                }) + '\n',
              ),
            );
          } else if (
            data.type === 'researchComplete' ||
            data.type === 'progress' ||
            data.type === 'heartbeat'
          ) {
            write(encoder.encode(JSON.stringify(data) + '\n'));
          }
        } else if (event === 'end') {
          write(
            encoder.encode(
              JSON.stringify({
                type: 'messageEnd',
              }) + '\n',
            ),
          );
          close();
          session.removeAllListeners();
        } else if (event === 'error') {
          write(
            encoder.encode(
              JSON.stringify({
                type: 'error',
                data: data.data,
              }) + '\n',
            ),
          );
          close();
          session.removeAllListeners();
        }
      });

      agent
        .searchAsync(session, {
          onReportProgress: (progress) => session.reportProgress(progress),
          chatHistory: history,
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
            ...resolveResearchMode(body),
            fileIds: body.files,
            systemInstructions: body.systemInstructions || 'None',
          },
        })
        .catch(async (error) => {
          traceEvent('agent.error', error);
          await db
            .update(messages)
            .set({
              status: 'error',
              errorMessage: searchError(error),
              responseBlocks: session.getAllBlocks(),
            })
            .where(eq(messages.backendId, session.id))
            .execute()
            .catch(() => {
              console.error('Failed to update the message status.');
            });
          session.emit('error', { data: searchError(error) });
        });

      req.signal.addEventListener('abort', () => {
        disconnect();
        close();
      });

      return new Response(responseStream.readable, {
        headers: {
          'Content-Type': 'text/event-stream',
          'X-Vane-Session-Id': session.id,
          Connection: 'keep-alive',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    });
  } catch (error) {
    return requestError(error);
  }
};
