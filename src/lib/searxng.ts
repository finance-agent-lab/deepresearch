import { getSearxngURL } from './config/serverRegistry';

export interface SearxngSearchOptions {
  categories?: string[];
  engines?: string[];
  language?: string;
  pageno?: number;
}

interface SearxngSearchResult {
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
  const searxngURL = getSearxngURL();

  if (!searxngURL) throw new Error('SearXNG is not configured');
  const url = new URL(`${searxngURL.replace(/\/+$/, '')}/search?format=json`);
  url.searchParams.append('q', query);

  if (!opts?.language && /\p{Script=Han}/u.test(query)) {
    url.searchParams.set('language', 'zh-CN');
  }

  if (opts) {
    Object.keys(opts).forEach((key) => {
      const value = opts[key as keyof SearxngSearchOptions];
      if (Array.isArray(value)) {
        url.searchParams.append(key, value.join(','));
        return;
      }
      url.searchParams.append(key, value as string);
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers:
        url.hostname === '127.0.0.1' ? { 'X-Real-IP': '127.0.0.1' } : undefined,
    });

    if (!res.ok) {
      throw new Error(`SearXNG error: ${res.statusText}`);
    }

    const data = await res.json();

    if (!Array.isArray(data.results))
      throw new Error('SearXNG JSON results unavailable');
    const results: SearxngSearchResult[] = data.results;
    const suggestions: string[] = data.suggestions;

    return { results, suggestions };
  } catch (err: any) {
    if (err.name === 'AbortError') {
      throw new Error('SearXNG search timed out');
    }
    throw new Error('SearXNG request failed', { cause: err });
  } finally {
    clearTimeout(timeoutId);
  }
};
