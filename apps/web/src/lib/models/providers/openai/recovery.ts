import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { traceEvent } from '../../../trace.ts';

const transient = new Set([
  'ECONNRESET',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_SOCKET',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

// The SDK wraps fetch errors, but a broken body can surface directly from
// undici. Never classify a provider's HTTP error or message as a socket error.
function connectionLoss(error: unknown): string | undefined {
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (
      error instanceof OpenAI.APIConnectionTimeoutError ||
      (error instanceof OpenAI.APIError &&
        !(error instanceof OpenAI.APIConnectionError)) ||
      error.name === 'AbortError' ||
      error.name === 'TimeoutError'
    )
      return;
    const code = 'code' in error && error.code;
    if (typeof code === 'string') return transient.has(code) ? code : undefined;
    if (!error.cause) {
      if (error instanceof TypeError && error.message === 'terminated')
        return 'stream_closed';
      if (
        (error instanceof OpenAI.APIConnectionError &&
          error.message === 'Connection error.') ||
        (error instanceof TypeError && error.message === 'fetch failed')
      )
        return 'disconnected';
      return;
    }
    error = error.cause;
  }
}

// Each chat/search request loads a fresh model. A retry can incur a second
// charge, so share two spare calls across all its research and writing stages.
export class ModelRecovery {
  private remaining = 2;

  async run<T>(
    kind: 'completion' | 'stream' | 'research_tools',
    timeout: number,
    cancel: AbortSignal | undefined,
    send: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    cancel?.throwIfAborted();
    const deadline = Date.now() + timeout;
    const expiry = new AbortController();
    const timer = setTimeout(() => expiry.abort(), timeout).unref();
    const signal = cancel
      ? AbortSignal.any([cancel, expiry.signal])
      : expiry.signal;
    const invoke = async () => {
      signal.throwIfAborted();
      const result = await send(signal);
      signal.throwIfAborted();
      return result;
    };
    try {
      try {
        return await invoke();
      } catch (error) {
        const reason = connectionLoss(error);
        const delayMs = 400 + Math.floor(Math.random() * 200);
        if (
          signal.aborted ||
          !reason ||
          !this.remaining ||
          Date.now() + delayMs >= deadline
        )
          throw error;
        this.remaining--;
        traceEvent('model.retry', {
          kind,
          reason,
          delayMs,
          remaining: this.remaining,
        });
        await delay(delayMs, undefined, { signal });
      }
      return await invoke();
    } catch (error) {
      cancel?.throwIfAborted();
      if (expiry.signal.aborted) throw new OpenAI.APIConnectionTimeoutError();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
