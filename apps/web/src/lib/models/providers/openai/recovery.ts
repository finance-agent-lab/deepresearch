import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { traceEvent } from '../../../trace.ts';

const transient = new Set([
  'ECONNRESET',
  'EPIPE',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

// The SDK wraps fetch errors, but a broken body can surface directly from
// undici. Never classify a provider's HTTP error or message as a socket error.
function connectionLoss(error: unknown): string | undefined {
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    // A socket can time out before our overall model deadline. The SDK drops
    // its cause and exposes this class for such failures before headers.
    if (error instanceof OpenAI.APIConnectionTimeoutError)
      return 'connection_timeout';
    if (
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
    kind: 'completion' | 'structured' | 'stream' | 'research_tools',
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
    const checkDeadline = () => {
      // The event loop may resume a request before an overdue timer fires.
      if (Date.now() >= deadline) expiry.abort();
      signal.throwIfAborted();
    };
    const invoke = async () => {
      checkDeadline();
      const result = await send(signal);
      checkDeadline();
      return result;
    };
    try {
      try {
        return await invoke();
      } catch (error) {
        // A gateway can give up before the model deadline with no
        // structured result. This is a fresh, private validation attempt,
        // never a reason to resubmit a tool action or streamed text.
        const reason =
          kind === 'structured' &&
          error instanceof OpenAI.APIError &&
          error.status === 524 &&
          error.headers?.get('x-should-retry') !== 'false'
            ? 'gateway_timeout_524'
            : connectionLoss(error);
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
      // A socket that breaks after headers bypasses the SDK's error wrapper.
      // Classify it like a pre-header disconnect so a later user retry can
      // resume verified groups, without accepting bytes from this attempt.
      if (
        error instanceof Error &&
        !(error instanceof OpenAI.APIError) &&
        connectionLoss(error)
      )
        throw new OpenAI.APIConnectionError({
          message: error.message,
          cause: error,
        });
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
