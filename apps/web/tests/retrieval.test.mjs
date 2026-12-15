import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { addAbortSignal, PassThrough } from 'node:stream';
import { timeouts } from '../src/lib/config/timeouts.ts';
import SessionManager from '../src/lib/session.ts';
import {
  mixSources,
  rankSnippets,
  readEvidence,
  selectExcerpt,
  snippets,
} from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

// Resolve the same application modules as Next.js, but stub the configured
// search endpoint so this test never reads the user's configuration.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/scraper.ts?deadline')) {
      const stub = {
        './pdfSource':
          'export const downloadSource = async url => ({url, pdf:true, bytes:Buffer.alloc(1)})',
        '@vane/pdf':
          'export const pdfErrorReason = () => "stub", extractPdfText = async (_, options) => options',
      }[specifier];
      if (stub)
        return next(
          'data:text/javascript,' + encodeURIComponent(stub),
          context,
        );
    }
    if (
      specifier === './config/serverRegistry' &&
      context.parentURL?.endsWith('/searxng.ts')
    ) {
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export const getSearxngURL = () => "https://test.invalid"',
      };
    }
    if (specifier.startsWith('@/lib/')) {
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    }
    if (specifier === './pdfSource' || specifier === './evidence') {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const { default: Scraper, extractHtmlSource } =
  await import('../src/lib/scraper.ts');
const { default: deadlineScraper } =
  await import('../src/lib/scraper.ts?deadline');
const { searchSearxng } = await import('../src/lib/searxng.ts');
const { executeSearch } =
  await import('../src/lib/agents/search/researcher/actions/search/baseSearch.ts');
const { default: scrapeURL } =
  await import('../src/lib/agents/search/researcher/actions/scrapeURL.ts');
hooks.deregister();

test('web downloads, PDF parsing and PDF vision receive their own configured deadlines', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const options = await deadlineScraper.scrape('https://test.invalid/slow.pdf');
  const limits = timeouts();
  assert.equal(timeout.mock.calls[0].arguments[0], limits.page);
  assert.equal(options.timeoutMs, limits.webPdf);
  assert.equal(options.visionTimeoutMs, limits.vision);
});

test('a longer SearXNG window is isolated per query and preserves caller cancellation', async (t) => {
  const previous = process.env.VANE_SEARCH_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.VANE_SEARCH_TIMEOUT_MS;
    else process.env.VANE_SEARCH_TIMEOUT_MS = previous;
  });
  process.env.VANE_SEARCH_TIMEOUT_MS = '75000';
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const timer = new AbortController();
    setTimeout(
      () => timer.abort(new DOMException('deadline', 'TimeoutError')),
      ms,
    );
    return timer.signal;
  });
  const waits = [];
  t.mock.method(
    globalThis,
    'fetch',
    (url, { signal }) =>
      new Promise((resolve, reject) => {
        assert.equal(url.searchParams.has('signal'), false);
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
        waits.push({ signal, resolve });
      }),
  );
  const slow = assert.rejects(
    searchSearxng('slow'),
    /SearXNG search timed out/,
  );
  t.mock.timers.tick(11000);
  assert.equal(waits[0].signal.aborted, false);
  const sibling = searchSearxng('sibling');
  t.mock.timers.tick(64000);
  await slow;
  assert.equal(waits[1].signal.aborted, false);
  waits[1].resolve(Response.json({ results: [] }));
  assert.deepEqual((await sibling).results, []);
  const caller = new AbortController();
  const cancelled = searchSearxng('cancel', { signal: caller.signal });
  caller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
});

const hit = (url, title = '摘要') => ({
  url,
  title,
  content: title + ' 的内容',
});

test('query interleaving, duplicate tracking URLs, malformed hits and disclosure ranking', () => {
  const first = snippets('产量', [
    null,
    hit('javascript:alert(1)'),
    hit('https://user:password@example.org'),
    hit('https://example.org/survey?utm_source=copy'),
    hit('https://example.org/survey#anchor'),
    hit('https://www.stats.gov.cn/output'),
  ]);
  const second = snippets('财报', [
    hit('https://www.stats.gov.cn/other'),
    hit('https://www.cninfo.com.cn/filing.pdf', '年度报告'),
  ]);
  assert.equal(first.length, 2);
  assert.equal(rankSnippets(first, [0, 0], false)[0], first[0]);
  const ranked = rankSnippets(first, [0, 0], true);
  assert.equal(ranked[0], first[1]);
  assert.deepEqual(mixSources([ranked, second], 3), [
    first[1],
    second[1],
    first[0],
  ]);
  assert.equal(mixSources([first, first], 10).length, 2);
  assert.deepEqual(
    mixSources([second], 2, new Set(['https://www.stats.gov.cn/output'])),
    [second[1], second[0]],
  );
});

test('table cells, published date and heading survive extraction without script text', async () => {
  const url = 'https://example.org/disclosure';
  const page = extractHtmlSource(
    `<title>业务明细</title>
    <meta property="article:published_time" content="2025-01-10T00:10:00+08:00">
    <nav>菜单</nav><main><h2>分部销售额</h2><script>ignore_me()</script>
    <table><caption>单位：万元</caption><tr><th>项目</th><th>2024</th><th>2025</th></tr>
    <tr><td>设备</td><td>1,230.40</td><td>−12.50</td></tr></table></main>`,
    url,
  );
  const excerpt = await readEvidence(
    snippets('销售额', [hit(url)])[0],
    async () => page,
    1600,
  );
  assert.equal(excerpt.metadata.evidenceType, 'excerpt');
  assert.equal(excerpt.metadata.publishedDate, '2025-01-10');
  assert.match(
    excerpt.content,
    /\[网页 第 1 段\]\n分部销售额\n单位：万元\n项目 \| 2024 \| 2025\n设备 \| 1,230\.40 \| −12\.50/,
  );
  assert.doesNotMatch(excerpt.content, /菜单|ignore_me/);
});

test('original PDF pages survive selection of late evidence, in document order', () => {
  const text =
    '[PDF 第 1 页]\n' +
    '背景'.repeat(700) +
    '\n[PDF 第 102 页]\n2024 revenue 150 million' +
    '\n[PDF 第 108 页]\n2025 revenue cash flow −3.2%';
  const excerpt = selectExcerpt(text, 'revenue cash flow', 120);
  assert.ok(excerpt.length <= 120);
  assert.equal(
    excerpt,
    '[PDF 第 102 页]\n2024 revenue 150 million\n\n[PDF 第 108 页]\n2025 revenue cash flow −3.2%',
  );
});

function input() {
  const researchBlock = {
    id: 'block',
    type: 'research',
    data: { subSteps: [] },
  };
  const session = new SessionManager();
  session.emitBlock(researchBlock);
  return {
    mode: 'speed',
    report: true,
    queries: ['a', 'b'],
    session,
    researchBlockId: researchBlock.id,
    researchBlock,
  };
}

test('failed websites trigger bounded further reading and never become snippet citations', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const query = url.searchParams.get('q');
    if (query === 'bad') throw new Error('simulated timeout');
    return Response.json({
      results: Array.from({ length: 6 }, (_, i) =>
        hit('https://' + query + '.example.org/' + i),
      ),
    });
  });
  const read = t.mock.method(Scraper, 'scrape', async (url) => {
    if (url.endsWith('/0')) throw new Error('error body must stay private');
    return { title: 'Disclosure', content: '原文 10.23 亿元' };
  });
  const results = await executeSearch(input());
  assert.equal(read.mock.callCount(), 5);
  assert.equal(results.length, 3);
  assert.ok(results.every((s) => s.metadata.evidenceType === 'excerpt'));
  assert.doesNotMatch(JSON.stringify(results), /private|bm25|snippet/);
  const quick = await executeSearch({ ...input(), report: false });
  assert.ok(quick.every((s) => s.metadata.evidenceType === 'excerpt'));
  await assert.rejects(
    executeSearch({ ...input(), queries: ['a', 'bad'] }),
    /SearXNG/,
  );
});

test('local BM25 promotes a relevant late result while evidence uses only the fetched original', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      results: [
        hit('https://example.org/news', '市场新闻'),
        hit('https://example.org/contact', '联系我们'),
        hit('https://example.org/guide', '新闻指南'),
        hit('https://example.org/data', '季节性校正 Seasonal adjustment 2025'),
      ],
    }),
  );
  const reads = t.mock.method(Scraper, 'scrape', async (url) => ({
    title: '原文',
    content: url.endsWith('/data') ? '本期未公布完整底表。' : '其他资料',
  }));
  const results = await executeSearch({
    ...input(),
    report: false,
    queries: ['季节性校正 Seasonal adjustment'],
  });
  assert.equal(reads.mock.calls[0].arguments[0], 'https://example.org/data');
  assert.equal(results[0].metadata.url, 'https://example.org/data');
  assert.match(results[0].content, /未公布完整底表/);
  assert.doesNotMatch(results[0].content, /Seasonal adjustment/);
  assert.equal(results.length, 2);
});

test('zero lexical overlap retains engine order and empty retrieval reads no pages', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json({
      results:
        url.searchParams.get('q') === 'empty'
          ? []
          : [
              hit('https://example.org/b', '甲'),
              hit('https://example.org/a', '乙'),
            ],
    }),
  );
  const reads = t.mock.method(Scraper, 'scrape', async () => ({
    title: '原文',
    content: '可读资料',
  }));
  assert.deepEqual(await executeSearch({ ...input(), queries: ['empty'] }), []);
  assert.equal(reads.mock.callCount(), 0);
  const results = await executeSearch({
    ...input(),
    queries: ['seasonal change'],
  });
  assert.deepEqual(
    results.map((s) => s.metadata.url),
    ['https://example.org/b', 'https://example.org/a'],
  );
});

test('a page deadline skips only that source, while caller cancellation propagates', async (t) => {
  const wrapped = (reason) =>
    new Promise((_, reject) =>
      addAbortSignal(AbortSignal.abort(reason), new PassThrough()).on(
        'error',
        reject,
      ),
    );
  const deadline = new DOMException('Page deadline', 'TimeoutError');
  const candidate = snippets('search', [hit('https://example.org/slow')])[0];
  for (const read of [
    () => Promise.reject(deadline),
    () => wrapped(deadline),
  ]) {
    const failures = [];
    assert.equal(
      await readEvidence(candidate, read, 200, '', (reason) =>
        failures.push(reason),
      ),
      undefined,
    );
    assert.deepEqual(failures, ['timeout']);
  }
  await assert.rejects(
    readEvidence(candidate, () => wrapped(), 200),
    { name: 'AbortError' },
  );
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      results: ['slow', 'other', 'original'].map((path) =>
        hit('https://example.org/' + path),
      ),
    }),
  );
  t.mock.method(Scraper, 'scrape', async (url) =>
    url.endsWith('/slow')
      ? wrapped(deadline)
      : { title: 'FY', content: '核查原文' },
  );
  const results = await executeSearch({
    ...input(),
    report: false,
    queries: ['年度披露'],
  });
  assert.deepEqual(
    results.map((s) => s.metadata.url),
    ['https://example.org/other', 'https://example.org/original'],
  );
  assert.ok(results.every((s) => s.content.includes('核查原文')));
});

test('challenge pages are not excerpts and model failures cannot be swallowed as unreadable websites', async () => {
  const candidate = snippets('search', [hit('https://example.org/')])[0];
  assert.equal(
    await readEvidence(
      candidate,
      async () => ({ title: 'Just a moment...', content: 'Please wait' }),
      200,
    ),
    undefined,
  );
  await assert.rejects(
    readEvidence(
      candidate,
      async () => {
        throw new Error('OpenAI vision failed');
      },
      200,
    ),
    /OpenAI vision failed/,
  );
});

test('explicit URL extraction omits empty pages and failures instead of citing errors', async (t) => {
  t.mock.method(Scraper, 'scrape', async (url) => {
    if (url.endsWith('/1')) throw new Error('unavailable');
    return {
      title: 'FY',
      content: url.endsWith('/2') ? '' : 'Cash flow: 12.3 million',
    };
  });
  const { results } = await scrapeURL.execute(
    {
      urls: [1, 2, 3].map((i) => 'https://example.org/' + i),
    },
    input(),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].metadata.url, 'https://example.org/3');
  assert.equal(results[0].metadata.evidenceType, 'excerpt');
  assert.match(results[0].content, /Cash flow: 12\.3 million/);
});

test('a late OCR excerpt retains its physical page and recognition warning', () => {
  const late = selectExcerpt(
    '[PDF 第 45 页]\n[OCR 待核]\n' +
      '前文'.repeat(290) +
      '\n营业收入 6300 万元 比较期间\n[PDF 第 46 页]\n后文',
    '营业收入',
    80,
  );
  assert.match(late, /^\[PDF 第 45 页\]\n\[OCR 待核\]\n营业收入/);
  assert.doesNotMatch(late, /46 页\]\n\[OCR 待核/);
});

test('web and PDF image passages keep their own review label even when the first lines are skipped', async () => {
  const vision = '[视觉识别 待核]';
  for (const location of ['', '[PDF 第 8 页]\n']) {
    const text =
      location +
      '背景介绍\n' +
      vision +
      '\n' +
      '其他'.repeat(300) +
      '\n市场销售额 5678 万元';
    const excerpt = selectExcerpt(text, '市场销售额', 48);
    assert.match(excerpt, /\[视觉识别 待核\]\n市场销售额 5678 万元/);
    if (location) assert.ok(excerpt.startsWith(location));
    else assert.doesNotMatch(excerpt, /PDF/);
  }
  const web = selectExcerpt(
    '原始正文\n\n' + vision + '\n图一\n\n' + vision + '\n图二',
    '图',
    200,
  );
  assert.match(web, /原始正文\n\n\[网页 第 4 段\]\n\[视觉识别 待核\]\n图一/);
  assert.match(web, /\[视觉识别 待核\]\n图二/);
  for (const status of ['ok', 'blank', 'timeout']) {
    const pdf = { errors: [], emptyPages: [], vision: [{ status }] };
    const item = await readEvidence(
      snippets('图示', [hit('https://example.org/report.pdf')])[0],
      async () => ({ content: '[PDF 第 1 页]\n原文', title: '图示', pdf }),
      300,
    );
    assert.equal(item.metadata.pdfPartial, status === 'timeout');
  }
});

test('visual questions select the late web figure with its original figure number', () => {
  const content = [
    '无关原文'.repeat(11),
    '[视觉识别 待核]',
    '网页配图 2',
    '说明'.repeat(311),
    '蓝线 | 月度 | 45 | 万元',
  ].join('\n');
  assert.match(
    selectExcerpt(content, '解读配图', 60),
    /\[视觉识别 待核\]\n网页配图 2\n蓝线/,
  );
});
