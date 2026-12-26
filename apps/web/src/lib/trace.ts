import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportMarkdown } from './utils/reportMarkdown.ts';
import type SessionManager from './session';
import type { Chunk } from './types';

type Run = {
  id: string;
  dir: string;
  route: string;
  started: number;
  seq: number;
  lost: number;
  closed: boolean;
  calls: number;
  usage: { prompt: number; completion: number; reportedCalls: number };
};
const runs = new AsyncLocalStorage<Run>();
const privateField =
  /^(?:headers?|authorization|config|configuration|cookie|set-cookie|api[_-]?key|private[_-]?key|password|secret|access[_-]?token|token|refresh[_-]?token|signature|embedding|embeddings|vector|vectors|reasoning_content|reasoning_details|encrypted_content|logprobs)$/i;

export function redactText(value: string) {
  const key = process.env.OPENAI_API_KEY;
  if (key && key.length >= 6 && value.includes(key))
    value = value.replaceAll(key, '[redacted]');
  return value
    .replace(
      /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
      '[image omitted]',
    )
    .replace(/\bsk-[\w-]{8,}/gi, '[redacted]')
    .replace(/\bBearer\s+[^\s"'\\]+/gi, 'Bearer [redacted]')
    .replace(/(https?:\/\/)[^\s/?#@]+@/gi, '$1[redacted]@')
    .replace(
      /([?&](?:key|api_?key|token|access_token|signature|sig|x-amz-signature|password|auth|secret)=)[^&#\s)"'\\]*/gi,
      '$1[redacted]',
    )
    .replace(
      /(\b(?:api[_-]?key|password|secret|access[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s,;"'\\]+/gi,
      '$1[redacted]',
    );
}

function encode(value: unknown, pretty = false) {
  return JSON.stringify(
    value,
    (field, item) => {
      if (privateField.test(field)) return '[redacted]';
      if (typeof item === 'string') return redactText(item);
      if (typeof item === 'bigint') return String(item);
      if (item instanceof Error) {
        const { name, message, status, code, request_id } = item as Error & {
          status?: number;
          code?: string;
          request_id?: string;
        };
        return {
          name,
          status,
          code,
          request_id,
          message: message.slice(0, 1200),
          frames: item.stack
            ?.split('\n')
            .filter((l) => l.trim().startsWith('at '))
            .slice(0, 8),
        };
      }
      return item;
    },
    pretty ? 2 : undefined,
  );
}

function write(run: Run, file: string, value: unknown) {
  try {
    const path = join(run.dir, file);
    const tmp = path + '.tmp';
    writeFileSync(
      tmp,
      typeof value === 'string' ? redactText(value) : encode(value, true),
      { mode: 0o600 },
    );
    renameSync(tmp, path);
  } catch {
    if (!run.lost++) console.warn('Trace output incomplete', run.id);
  }
}

export function tracing() {
  return !!runs.getStore() && !runs.getStore()?.closed;
}

export function currentTraceId() {
  return tracing() ? runs.getStore()?.id : undefined;
}

export function traceEvent(name: string, data: unknown) {
  const run = runs.getStore();
  if (!run || run.closed) return;
  const now = Date.now();
  try {
    appendFileSync(
      join(run.dir, 'events.jsonl'),
      encode({
        seq: ++run.seq,
        at: new Date(now).toISOString(),
        elapsedMs: now - run.started,
        name,
        data,
      }) + '\n',
      { mode: 0o600 },
    );
  } catch {
    if (!run.lost++) console.warn('Trace events incomplete', run.id);
  }
}

export function traceModel(kind: string, request: unknown) {
  const run = runs.getStore();
  if (!run || run.closed) return;
  const started = Date.now();
  const callId = ++run.calls;
  traceEvent('model.request', { callId, kind, request });
  return (
    response: unknown,
    usage?: { prompt_tokens: number; completion_tokens: number } | null,
    error?: unknown,
  ) => {
    if (usage) {
      run.usage.prompt += usage.prompt_tokens ?? 0;
      run.usage.completion += usage.completion_tokens ?? 0;
      run.usage.reportedCalls++;
    }
    traceEvent(error ? 'model.error' : 'model.response', {
      callId,
      kind,
      response,
      usage,
      error,
      durationMs: Date.now() - started,
    });
  };
}

function summary(
  run: Run,
  status: 'running' | 'failed' | 'completed',
  extra = {},
) {
  write(run, 'run.json', {
    id: run.id,
    route: run.route,
    status,
    startedAt: new Date(run.started).toISOString(),
    node: process.version,
    version: process.env.NEXT_PUBLIC_VERSION,
    sourceFingerprint: process.env.VANE_SOURCE_FINGERPRINT,
    durationMs: Date.now() - run.started,
    events: run.seq,
    writeErrors: run.lost,
    modelCalls: run.calls,
    usage: run.usage,
    ...extra,
  });
}

function startRun(route: string) {
  if (process.env.VANE_TRACE !== '1') return;
  const id = randomUUID();
  const dir = join(process.env.DATA_DIR || process.cwd(), 'data', 'traces', id);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    console.warn('Could not create local trace directory');
    return;
  }
  const run: Run = {
    id,
    dir,
    route,
    started: Date.now(),
    seq: 0,
    lost: 0,
    closed: false,
    calls: 0,
    usage: { prompt: 0, completion: 0, reportedCalls: 0 },
  };
  return run;
}

// Upload traces contain only operational metadata, never image bytes or filenames.
export async function withUploadTrace(handler: () => Promise<Response>) {
  const run = startRun('upload');
  if (!run) return handler();
  return runs.run(run, async () => {
    const response = await handler();
    response.headers.set('X-Vane-Trace-Id', run.id);
    summary(run, response.ok ? 'completed' : 'failed', {
      httpStatus: response.status,
    });
    run.closed = true;
    return response;
  });
}

// Only validated request bodies enter the trace, never HTTP headers or provider configs.
// The session, not the HTTP response, owns completion: chat can outlive a disconnect.
export async function withTrace(
  route: string,
  body: { query?: string; message?: { content: string } },
  session: SessionManager,
  handler: () => Promise<Response>,
) {
  const run = startRun(route);
  if (!run) return handler();
  const { id } = run;
  return runs.run(run, async () => {
    write(run, 'request.json', body);
    write(run, 'prompt.md', body.message?.content ?? body.query ?? '');
    traceEvent('run.start', { route, sessionId: session.id });
    summary(run, 'running');
    let answer = '';
    let reviewed = false;
    let sources: Chunk[] = [];
    const finish = (error?: unknown) => {
      if (run.closed) return;
      const blocks = session.getAllBlocks();
      // Batched patches replace the original source block. Resolve the final
      // citations from the same snapshot as the saved text, including sources
      // added by later chapters. /api/search sends searchResults directly.
      const sourceBlocks = blocks.filter((b) => b.type === 'source');
      if (sourceBlocks.length) sources = sourceBlocks.flatMap((b) => b.data);
      const text =
        blocks
          .flatMap((b) => (b.type === 'text' ? [b.data] : []))
          .join('\n\n') || answer;
      write(run, 'blocks.json', blocks);
      write(run, 'answer.md', text);
      write(run, 'sources.json', sources);
      if (!error && reviewed && text.trim())
        write(run, 'report.md', reportMarkdown(text, sources));
      const status = error ? 'failed' : 'completed';
      const stats = { characters: text.length, sources: sources.length, error };
      traceEvent('run.' + status, stats);
      summary(run, status, stats);
      run.closed = true;
    };
    const detach = session.subscribe((event, data) => {
      if (event === 'end') return finish();
      if (event === 'error') return finish(data);
      if (event !== 'data') return;
      if (
        data.type === 'searchResults' ||
        (data.type === 'block' && data.block.type === 'source')
      ) {
        sources = data.block?.data ?? data.data;
        write(run, 'sources.json', sources);
      }
      if (data.type === 'response') answer += data.data;
      if (
        data.type === 'reportReview' ||
        (data.type === 'block' && data.block.type === 'reportReview')
      )
        reviewed = true;
      if (data.type === 'researchComplete')
        traceEvent('research.complete', { sourceCount: sources.length });
    });
    try {
      const response = await handler();
      response.headers.set('X-Vane-Trace-Id', id);
      if (!response.ok && !run.closed) finish({ status: response.status });
      return response;
    } catch (error) {
      detach();
      finish(error);
      throw error;
    }
  });
}
