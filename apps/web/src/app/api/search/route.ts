import { withTrace, traceEvent } from '@/lib/trace';
import { searchError, requestError } from '@/lib/agents/search/errors';
import ModelRegistry from '@/lib/models/registry';
import { z } from 'zod';
import SessionManager from '@/lib/session';
import type { ChatTurnMessage } from '@/lib/types';
import APISearchAgent from '@/lib/agents/search/api';

const model = z.object({
  providerId: z.string().min(1),
  key: z.string().min(1),
});
const searchRequest = z.object({
  deepResearch: z.boolean().default(false),
  optimizationMode: z.enum(['speed', 'balanced', 'quality']).default('speed'),
  sources: z.array(z.enum(['web', 'academic', 'discussions'])),
  chatModel: model,
  embeddingModel: z.never().optional(),
  query: z.string().trim().min(1),
  history: z
    .array(z.tuple([z.enum(['human', 'user', 'assistant']), z.string()]))
    .default([]),
  stream: z.boolean().default(false),
  systemInstructions: z.string().nullish(),
});

export const POST = async (req: Request) => {
  try {
    const parsed = searchRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        {
          message: 'Invalid search request',
          fields: parsed.error.issues.map((issue) => issue.path.join('.')),
        },
        { status: 400 },
      );
    }
    const body = parsed.data;

    const session = new SessionManager();
    return await withTrace('search', body, session, async () => {
      const registry = new ModelRegistry();

      const llm = await registry.loadChatModel(
        body.chatModel.providerId,
        body.chatModel.key,
      );
      const history: ChatTurnMessage[] = body.history.map((msg) => {
        return msg[0] !== 'assistant'
          ? { role: 'user', content: msg[1] }
          : { role: 'assistant', content: msg[1] };
      });

      const agent = new APISearchAgent();

      agent
        .searchAsync(session, {
          onReportProgress: (progress) => session.reportProgress(progress),
          chatHistory: history,
          config: {
            llm: llm,
            sources: body.sources,
            deepResearch: body.deepResearch,
            mode: body.deepResearch ? 'quality' : body.optimizationMode,
            fileIds: [],
            systemInstructions: body.systemInstructions || '',
          },
          followUp: body.query,
          chatId: crypto.randomUUID(),
          messageId: crypto.randomUUID(),
        })
        .catch((error) => {
          traceEvent('agent.error', error);
          session.emit('error', { data: searchError(error) });
        });

      if (!body.stream) {
        return new Promise<Response>((resolve) => {
          let message = '';
          let sources: any[] = [];
          let reportMarkdown: string | undefined;
          let reportReview: string | undefined;

          session.subscribe((event: string, data: Record<string, any>) => {
            if (event === 'data') {
              try {
                if (data.type === 'response') {
                  message += data.data;
                } else if (data.type === 'searchResults') {
                  sources = data.data;
                } else if (data.type === 'reportMarkdown') {
                  reportMarkdown = data.data;
                } else if (data.type === 'reportReview') {
                  reportReview = data.data;
                }
              } catch (error) {
                resolve(
                  Response.json(
                    { message: 'Error parsing data' },
                    { status: 500 },
                  ),
                );
              }
            }

            if (event === 'end') {
              resolve(
                Response.json(
                  { message, sources, reportMarkdown, reportReview },
                  { status: 200 },
                ),
              );
            }

            if (event === 'error') {
              resolve(Response.json({ message: data.data }, { status: 502 }));
            }
          });
        });
      }

      const encoder = new TextEncoder();

      const abortController = new AbortController();
      const { signal } = abortController;

      const stream = new ReadableStream({
        start(controller) {
          let sources: any[] = [];

          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                type: 'init',
                data: 'Stream connected',
              }) + '\n',
            ),
          );

          signal.addEventListener('abort', () => {
            disconnect();

            try {
              controller.close();
            } catch (error) {}
          });

          const disconnect = session.subscribeStream(
            (event: string, data: Record<string, any>) => {
              if (event === 'data') {
                if (signal.aborted) return;

                try {
                  if (
                    data.type === 'response' ||
                    data.type === 'progress' ||
                    data.type === 'heartbeat' ||
                    data.type === 'reportMarkdown' ||
                    data.type === 'reportReview'
                  ) {
                    controller.enqueue(
                      encoder.encode(
                        JSON.stringify({
                          type: data.type,
                          data: data.data,
                        }) + '\n',
                      ),
                    );
                  } else if (data.type === 'searchResults') {
                    sources = data.data;
                    controller.enqueue(
                      encoder.encode(
                        JSON.stringify({
                          type: 'sources',
                          data: sources,
                        }) + '\n',
                      ),
                    );
                  }
                } catch (error) {
                  controller.error(error);
                }
              }

              if (event === 'end') {
                if (signal.aborted) return;

                controller.enqueue(
                  encoder.encode(
                    JSON.stringify({
                      type: 'done',
                    }) + '\n',
                  ),
                );
                controller.close();
              }

              if (event === 'error') {
                if (signal.aborted) return;

                controller.enqueue(
                  encoder.encode(
                    JSON.stringify({ type: 'error', data: data.data }) + '\n',
                  ),
                );
                controller.close();
              }
            },
          );
        },
        cancel() {
          abortController.abort();
        },
      });

      return new Response(stream, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    });
  } catch (error) {
    return requestError(error);
  }
};
