import { traceEvent } from '@/lib/trace';
import { getSearxngURL } from './config/serverRegistry';
import { timeouts } from './config/timeouts.ts';

export interface SearxngSearchOptions {
  categories?: string[];
  engines?: string[];
  language?: string;
  pageno?: number;
  signal?: AbortSignal;
}

export interface SearxngSearchResult {
  publishedDate?: string;
  title: string;
  url: string;
  img_src?: string;
  thumbnail_src?: string;
  thumbnail?: string;
  content?: string;
  author?: string;
  iframe_src?: string;
}

export const searchSearxng = async (
  query: string,
  opts?: SearxngSearchOptions,
) => {
  const started = Date.now();
  const requestId = crypto.randomUUID();
  const timeoutMs = timeouts().search;
  const { signal: caller, ...params } = opts ?? {};
  caller?.throwIfAborted();
  // Keep request credentials, provider settings and headers out of the trace.
  traceEvent('searxng.request', {
    requestId,
    timeoutMs,
    query,
    categories: opts?.categories,
    engines: opts?.engines,
    language:
      opts?.language || (/\p{Script=Han}/u.test(query) ? 'zh-CN' : undefined),
    pageno: opts?.pageno,
  });
  let url: URL;
  try {
    const searxngURL = getSearxngURL();
    if (!searxngURL) throw new Error('SearXNG is not configured');
    url = new URL(`${searxngURL.replace(/\/+$/, '')}/search?format=json`);
  } catch (error) {
    traceEvent('searxng.error', {
      requestId,
      query,
      durationMs: Date.now() - started,
      reason: 'unconfigured_or_invalid_endpoint',
    });
    throw error;
  }
  url.searchParams.append('q', query);

  if (!opts?.language && /\p{Script=Han}/u.test(query)) {
    url.searchParams.set('language', 'zh-CN');
  }

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined)
      url.searchParams.append(
        key,
        Array.isArray(value) ? value.join(',') : String(value),
      );
  }

  let status: number | undefined;
  let stage = 'request';
  // A deadline belongs to one search, never a batch of parallel queries.
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;

  try {
    const res = await fetch(url, {
      signal,
      cache: 'no-store',
      headers:
        url.hostname === '127.0.0.1' ? { 'X-Real-IP': '127.0.0.1' } : undefined,
    });

    status = res.status;
    if (!res.ok) {
      throw new Error(`SearXNG error: ${res.statusText}`);
    }

    stage = 'json';
    const data = await res.json();
    traceEvent('searxng.response', {
      requestId,
      query,
      status,
      durationMs: Date.now() - started,
      data,
    });
    stage = 'results';

    if (!Array.isArray(data.results))
      throw new Error('SearXNG JSON results unavailable');
    const results: SearxngSearchResult[] = data.results;
    const suggestions: string[] = data.suggestions;

    return { results, suggestions };
  } catch (err) {
    const timedOut = deadline.aborted && signal.reason === deadline.reason;
    traceEvent('searxng.error', {
      requestId,
      query,
      stage,
      status,
      durationMs: Date.now() - started,
      reason: timedOut
        ? 'timeout'
        : err instanceof Error
          ? err.name
          : 'unknown',
    });
    if (timedOut) throw new Error('SearXNG search timed out', { cause: err });
    caller?.throwIfAborted();
    if (err instanceof Error && err.name === 'AbortError') throw err;
    throw new Error('SearXNG request failed', { cause: err });
  }
};
