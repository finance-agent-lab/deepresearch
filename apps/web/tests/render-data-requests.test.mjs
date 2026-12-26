import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Exercise the real route callback and DOM readiness loop. The document is
// already stable when its next data request arrives between the two polls.
test('a denied data request prevents publishing a stable introduction alone', async (t) => {
  const mockURL = 'data:text/javascript,' + encodeURIComponent(`
    export const mock = {};
    export const chromium = { launch: async () => mock.browser };
    export const downloadSource = (...args) => mock.download(...args);
    export const timeouts = () => ({ page: 10000, render: 10000 });
    export const setTimeout = async () => { mock.now += 1300; };
    export const traceEvent = () => {};
    export const webVision = () => undefined, withFigures = page => page;
    export const figureUrls = () => [], readWebImage = () => {}, imageType = () => {};
    export const pdfVisionFailure = () => false, failedPdfSummary = () => {};
    export const extractPdfText = () => {}, pdfErrorReason = () => {};
  `);
  const { mock } = await import(mockURL);
  const mocks = new Set([
    'playwright', './pdfSource', './config/timeouts.ts', '@/lib/trace',
    './vision/web.ts', './vision/image.ts', './vision/pdf.ts', '@vane/pdf',
    'node:timers/promises',
  ]);
  const scraperURL = new URL('../src/lib/scraper.ts?render-data', import.meta.url);
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === scraperURL.href && mocks.has(name))
        return { shortCircuit: true, url: mockURL };
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: Scraper } = await import(scraperURL.href);
  const address = 'https://publication.invalid/report';
  const local = 'https://publication.invalid/page2';
  const other = 'https://records.invalid/page2';
  const initial = '<main>Loading</main><script>fetch("/page2").then(read)</script>';
  const stable = '<main><p>Only the introduction.</p></main>';
  mock.now = Date.now();
  t.mock.method(Date, 'now', () => mock.now);

  for (const [type, url, method, incomplete] of [
    ['fetch', other, 'GET', true],
    ['xhr', other, 'GET', true],
    ['xhr', local, 'POST', true],
    ['fetch', local, 'HEAD', true],
    ['image', other, 'GET', false],
    ['font', other, 'GET', false],
    ['fetch', local, 'GET', false],
    ['xhr', local, 'GET', false],
  ]) {
    const downloads = [];
    const aborted = [];
    let handler;
    let polls = 0;
    mock.download = async (target, _signal, _bytes, origin) => {
      downloads.push([target.href, origin]);
      return {
        url: target, contentType: 'text/html', bytes: Buffer.from(initial),
      };
    };
    const request = (kind, target, verb) => handler({
      request: () => ({
        url: () => target, method: () => verb, resourceType: () => kind,
      }),
      abort: async () => aborted.push(target),
      fulfill: async () => {},
    });
    mock.browser = {
      close: async () => {},
      newContext: async () => ({
        routeWebSocket: async () => {},
        route: async (_, callback) => { handler = callback; },
        newPage: async () => ({
          goto: () => request('document', address, 'GET'),
          content: async () => {
            if (++polls === 2) await request(type, url, method);
            if (polls > 3) throw new Error('Unexpected extra poll');
            return stable;
          },
        }),
      }),
    };
    const result = Scraper.scrape(address);
    if (incomplete) await assert.rejects(result, /Page data request failed/);
    else assert.equal((await result).content, 'Only the introduction.');
    const allowed = url === local && method === 'GET';
    assert.equal(polls, allowed ? 3 : 2);
    assert.deepEqual(aborted, allowed ? [] : [url]);
    assert.deepEqual(downloads, [
      [address, undefined],
      ...(allowed ? [[local, new URL(address).origin]] : []),
    ]);
  }
});
