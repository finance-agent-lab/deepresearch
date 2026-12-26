import {
  createDispatchFilter,
  isEmbeddedPreview,
  unusablePage,
} from '../src/lib/agents/search/researcher/actions/search/webQuality.ts';
function uniqueArticle() {
  const duplicate = createDispatchFilter();
  return (record) => !duplicate(record);
}
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { addAbortSignal, PassThrough } from 'node:stream';
import { timeouts } from '../src/lib/config/timeouts.ts';
import SessionManager from '../src/lib/session.ts';
import { clearOriginals } from '../src/lib/agents/search/researcher/actions/search/originals.ts';
import {
  mixSources,
  rankSnippets,
  readEvidence,
  snippets,
} from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

// Resolve the same application modules as Next.js, but stub the configured
// search endpoint so this test never reads the user's configuration.
const traceStub =
  'export const captured = []; export const traceEvent = (name,data) => captured.push({name,data});';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/scraper.ts?deadline')) {
      const stub = {
        '@/lib/trace': traceStub,
        './pdfSource': `export const downloadSource = async url => url.pathname.endsWith('.csv')
            ? {url, pdf:false, contentType:'text/csv', bytes:Buffer.from('monthly,123\\n'.repeat(34000)+'private-tail,987')}
            : {url, pdf:true, bytes:Buffer.alloc(1)};`,
        '@vane/pdf': `export const pdfErrorReason = () => "stub", extractPdfText = async (_, options) =>
            ({...options,title:'private-title',content:'private-text',pdf:{truncated:'pages',scannedPages:500,totalPages:580}});`,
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
const {
  default: Scraper,
  extractHtmlSource,
  inspectHtmlSource,
  renderReadiness,
} = await import('../src/lib/scraper.ts');
const { default: deadlineScraper } =
  await import('../src/lib/scraper.ts?deadline');
const { captured } = await import(
  'data:text/javascript,' + encodeURIComponent(traceStub)
);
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
  assert.equal(options.maxPages, undefined);
  assert.equal(options.maxChars, undefined);
  assert.equal(options.nativeOnly, true);
  assert.equal(options.resumeNativeTimeout, true);
  assert.equal(options.ocr, false);
  const long = await deadlineScraper.scrape(
    'https://test.invalid/long.pdf',
    {},
  );
  assert.equal(long.maxPages, undefined);
  assert.equal(long.maxChars, undefined);
  assert.equal(long.profile, undefined);
  assert.equal(long.resumeNativeTimeout, true);
  assert.equal(long.timeoutMs, limits.webPdf);
  const csv = await deadlineScraper.scrape('https://test.invalid/table.csv');
  assert.ok(csv.content.indexOf('private-tail') > 360000);
  assert.equal(csv.method, 'native');
  assert.equal(csv.tableFormat, 'csv');
  const documents = captured
    .filter((e) => e.name === 'scrape.document')
    .map((e) => e.data);
  assert.deepEqual(documents[1].unscannedPages, { from: 501, to: 580 });
  assert.equal(documents[1].pdf.truncated, 'pages');
  assert.equal(documents[2].characters, csv.content.length);
  assert.doesNotMatch(
    JSON.stringify(captured),
    /private-title|private-tail|private-text|monthly/,
  );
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

test('rendering targets unfinished articles and tables without treating page length or analytics as readiness', () => {
  const url = 'https://example.org/study';
  const intro = '<p>' + 'A complete-looking introduction. '.repeat(80) + '</p>';
  const inspect = (body) => inspectHtmlSource('<main>' + body + '</main>', url);
  const scripts = '<script src="/study.js"></script>';
  const staticArticle = inspect(
    intro +
      '<script type="application/ld+json">{"text":"a.append(1)"}</script>' +
      '<script src="/analytics.js"></script>',
  );
  assert.equal(staticArticle.signal, undefined);
  assert.equal(inspect('<p>Valid short report.</p>' + scripts).signal, undefined);
  assert.equal(inspect('<div id="root"></div>' + scripts).signal, 'shell');
  const header = '<table><thead><tr><th>Year</th><th>Amount</th></tr></thead>';
  const initial = inspect(intro + header + '<tbody></tbody></table>' + scripts);
  assert.ok(initial.page.content.length > 120);
  assert.equal(initial.signal, 'table');
  const ready = renderReadiness(initial);
  assert.equal(ready(initial, 0, 0, 0), false);
  assert.equal(ready(initial, 3200, 1, 0), false);
  const table =
    header + '<tbody><tr><td>2025</td><td>17</td></tr></tbody></table>';
  const pending = inspect(
    intro + table + '<p aria-busy="true">Details</p>' + scripts,
  );
  assert.equal(ready(pending, 6000, 1, 0), false);
  const draft = inspect(intro + table + scripts);
  assert.equal(ready(draft, 6100, 1, 0), false);
  assert.equal(ready(draft, 7900, 2, 1), false);
  assert.equal(ready(draft, 8400, 2, 0), false);
  // The next request started and finished between snapshots.
  assert.equal(ready(draft, 9800, 3, 0), false);
  const changed = inspect(intro + table.replace('17', '12') + scripts);
  assert.equal(ready(changed, 11100, 3, 0), false);
  const final = inspect(
    intro +
      table.replace('17', '12') +
      '<footer>Count excludes withdrawals.</footer>' +
      scripts,
  );
  assert.equal(ready(final, 12200, 3, 0), false);
  assert.equal(ready(final, 13500, 3, 0), true);
  assert.match(final.page.content, /2025 \| 12\nCount excludes withdrawals\.$/);
});

test('a scheduled correction has to change the draft and may produce a shorter complete original', () => {
  const url = 'https://example.org/notice';
  const initial = inspectHtmlSource(
    '<article>' +
      'Draft subject to review. '.repeat(50) +
      '</article><script>setTimeout(() => document.querySelector("article").textContent = "Withdrawn.", 3000)</script>',
    url,
  );
  assert.equal(initial.signal, 'script');
  const ready = renderReadiness(initial);
  assert.equal(ready(initial, 0, 0, 0), false);
  assert.equal(ready(initial, 2800, 0, 0), false);
  const final = inspectHtmlSource('<article>Withdrawn.</article>', url);
  assert.equal(ready(final, 3100, 0, 0), false);
  assert.equal(ready(final, 4400, 0, 0), true);
  assert.equal(final.page.content, 'Withdrawn.');
});

test('article corrections, semantic endnotes and referenced side notes retain their original order', () => {
  const page = extractHtmlSource(
    '<article><p aria-describedby="scope">Value 10 <a href="#note">1</a></p>' +
      '<footer>Revised value 11.</footer></article>' +
      '<aside>Subscribe</aside><aside id="scope">Scope 2025.</aside>' +
      '<aside><p id="note">Only retained sites.</p></aside>' +
      '<aside role="doc-endnotes">Erratum applies to table 3.</aside>' +
      '<footer><nav>Home</nav><p hidden>Hidden</p>End of study.</footer>',
    'https://example.org/notes',
  );
  assert.equal(
    page.content,
    'Value 10 1\nRevised value 11.\nScope 2025.\nOnly retained sites.\nErratum applies to table 3.\nEnd of study.',
  );
});

test('a form wrapping a long publication retains the table, linked note and final correction in order', () => {
  const introduction = 'Initial research description. '.repeat(13000).trim();
  const page = extractHtmlSource(
    '<p>' + introduction + '</p><form id="edition" method="post">' +
      '<input type="hidden" value="private-state">' +
      '<fieldset><legend>Observed sample</legend><p>Public figures</p>' +
      '<table><caption>Counts</caption>' +
      '<tr><th>Period</th><th>Value</th></tr>' +
      '<tr><td>2025</td><td aria-describedby="scope">12</td></tr>' +
      '<tr><td><input value="private"></td><td><button>Submit</button></td></tr>' +
      '</table></fieldset>' +
      '<aside id="scope">Withdrawals excluded.</aside>' +
      '<footer>Correction applies to the final period.</footer>' +
      '</form>End of publication.',
    'https://example.org/wrapped',
  );
  assert.equal(
    page.content,
    [
      introduction,
      'Observed sample',
      'Public figures',
      'Counts',
      'Period | Value',
      '2025 | 12',
      'Withdrawals excluded.',
      'Correction applies to the final period.',
      'End of publication.',
    ].join('\n'),
  );
});

test('control values and private editable descendants cannot become text, figures or loading signals', () => {
  const result = inspectHtmlSource(
    '<form id="edition">Before<input type="password" value="private">After' +
      '<input type="text" value="private"><input type="hidden" value="private">' +
      '<textarea>private</textarea><select><option selected>private</option></select>' +
      '<datalist><option>private</option></datalist><output>private</output>' +
      '<button><img src="/private.png" alt="chart">private</button>' +
      '<div role="textbox" aria-busy="true">private</div>' +
      '<div contenteditable="plaintext-only">private</div>' +
      '<table><tr><td><input name="q" value="private"></td></tr></table>' +
      '<script src="/metrics.js"></script>' +
      '<div aria-hidden="TRUE">private</div><p hidden>private</p>' +
      '<p style="display:none">private</p>' +
      '<div contenteditable="false">Published correction.</div></form>' +
      '<textarea form="edition">private</textarea><output form="edition">private</output>',
    'https://example.org/wrapped',
  );
  assert.equal(result.page.content, 'Before After\nPublished correction.');
  assert.deepEqual(result.page.figures, []);
  assert.equal(result.pending, undefined);
  assert.equal(result.signal, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('blocks inside cells cannot fuse amounts and preformatted rows keep empty tab columns', () => {
  const tsv = '\t类别\t本期\t上期\n甲\t\t12\t\n乙\t设备\t\t34';
  const page = extractHtmlSource(
    '<article><dl><dt>取值</dt><dd>12</dd><dd>34</dd></dl>' +
      '<table><tr><th>期间</th><th>读数</th></tr>' +
      '<tr><td>甲</td><td>12<br>34</td></tr>' +
      '<tr><td>乙</td><td><p>56</p><p>78</p></td></tr>' +
      '<tr><td>丙</td><td><span>1,</span><span>234.5</span></td></tr></table>' +
      '<table><tr><td><pre>' + tsv + '</pre></td></tr></table>' +
      '<footer>修订只涉及上期。</footer></article>',
    'https://example.org/tables',
  );
  assert.equal(page.method, 'native');
  assert.equal(
    page.content,
    '取值\n12\n34\n期间 | 读数\n甲 | 12 34\n乙 | 56 78\n丙 | 1,234.5\n\n' +
      tsv + '\n修订只涉及上期。',
  );
});

test('the only visible two-cell row remains structurally distinct from a pipe in prose', () => {
  const url = 'https://example.org/single-row';
  const text = 'Scope | qualifications. The rest is independent.';
  const cell = 'The count was provisional. A late correction reduced it to 12.';
  for (const blank of ['', '<tr><td></td><td> </td></tr>']) {
    const page = extractHtmlSource(
      '<article><p>' + text + '</p><table>' + blank +
        '<tr><th>West</th><td>' + cell + '</td></tr></table></article>',
      url,
    );
    assert.equal(page.content, text + '\n| West | ' + cell + ' |');
  }
});

test('adjacent HTML tables retain distinct headers even inside one layout cell', () => {
  const tables =
    '<table><tr><th>地区</th><th>元</th></tr><tr><td>甲</td><td>1</td></tr></table>' +
    ' \n<table><tr><th>地区</th><th>万元</th></tr><tr><td>乙</td><td>2</td></tr></table>';
  for (const body of [
    tables,
    '<table><tr><td>' + tables + '</td></tr></table>',
  ]) {
    const page = extractHtmlSource(body, 'https://example.org/tables');
    assert.equal(page.content, '地区 | 元\n甲 | 1\n\n地区 | 万元\n乙 | 2');
  }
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
  );
  assert.equal(excerpt.metadata.evidenceType, 'excerpt');
  assert.equal(excerpt.metadata.publishedDate, '2025-01-10');
  assert.match(
    excerpt.content,
    /分部销售额\n单位：万元\n项目 \| 2024 \| 2025\n设备 \| 1,230\.40 \| −12\.50/,
  );
  assert.doesNotMatch(excerpt.content, /菜单|ignore_me/);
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
    return { title: 'Disclosure', content: '原文 10.23 亿元\n' + url };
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
  const reads = t.mock.method(Scraper, 'scrape', async (url) => ({
    title: '原文',
    content: '可读资料 ' + url.at(-1),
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
      await readEvidence(candidate, read, (reason) => failures.push(reason)),
      undefined,
    );
    assert.deepEqual(failures, ['timeout']);
  }
  await assert.rejects(
    readEvidence(candidate, () => wrapped()),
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
      : { title: 'FY', content: '年度披露核查原文' },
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
    await readEvidence(candidate, async () => ({
      title: 'Just a moment...',
      content: 'Please wait',
    })),
    undefined,
  );
  await assert.rejects(
    readEvidence(candidate, async () => {
      throw new Error('OpenAI vision failed');
    }),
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

test('report reading refills a rejected template, a navigation shell and an unrelated statistical release', async (t) => {
  const query = '2025年工业生产 产量 动力电池';
  const docs = [
    {
      title: '股票数据',
      content:
        '{{data.item}}\n'.repeat(10) +
        '免责声明：\n' +
        '免责声明内容'.repeat(40),
    },
    { title: '导航', content: '首页\n联系我们\n' + '搜索\n通知\n'.repeat(12) },
    {
      title: '2025年钢铁产量',
      content: '2025年工业生产统计中，钢铁产量增加了3%。',
    },
    {
      title: '动力电池产量统计公报',
      content: '动力电池产量第一季度同比增加。',
    },
    {
      title: 'Battery manufacturing',
      content: 'This report is an English translation.',
    },
    { title: '动力电池企业', content: '本季度生产变化受季节性影响。' },
  ];
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      results: docs.map((_, i) =>
        hit('https://example.org/' + i, '同一搜索摘要'),
      ),
    }),
  );
  const read = t.mock.method(
    Scraper,
    'scrape',
    async (url) => docs[Number(url.at(-1))],
  );
  const results = await executeSearch({ ...input(), queries: [query] });
  assert.equal(read.mock.callCount(), 6);
  assert.deepEqual(
    results.map((s) => s.metadata.title),
    docs.slice(3).map((d) => d.title),
  );
});

test('only identical publications collapse, preserving late corrections, title changes and conflicts', () => {
  const query = '2026年 动力电池 产量';
  const title = '2026年度动力电池产量再创历史新高，同比上升10%';
  const line =
    '2026年全国规模以上工业企业公布的最新数据显示，动力电池产量同比增长10%，已连续三个季度实现增长。该统计按当年实际生产数量计算。';
  const make = (id, text, extra = {}) => ({
    metadata: {
      url: 'https://' + id + '.example/news',
      query,
      title,
      evidenceType: 'excerpt',
      ...extra,
    },
    content: '[网页 第 1 段]\n' + text,
  });
  const original = make('agency', line + '\n免责声明：出版者', {
    url: 'https://agency.gov/production',
  });
  const copy = make('copy', line + '\n免责声明：出版者');
  const later = make('later', line + '\n免责声明：出版者\n注：剔除试生产。');
  const amended = make('amended', line + '\n免责声明：出版者\n注：含试生产。');
  const changedTitle = make('retitled', line + '\n免责声明：出版者', {
    title: title + ' - 撤回',
  });
  const correction = make('corrected', line.replace('10%', '11%'));
  const context = make('context', line + '\n勘误：产量下降。');
  const conflict = make('alternative', line, { evidenceRole: 'conflict' });
  const issuer = make('issuer', '沪硅产业 300mm 硅片销售增长。', {
    query: '沪硅产业 上交所 2026年 半年度报告 300毫米硅片 销量',
    title: '沪硅产业',
  });
  const selected = [
    original,
    copy,
    later,
    amended,
    changedTitle,
    correction,
    context,
    issuer,
    conflict,
    copy,
  ].filter(uniqueArticle());
  assert.deepEqual(
    selected.map((s) => s.metadata.url).sort(),
    [
      correction,
      context,
      original,
      issuer,
      conflict,
      later,
      amended,
      changedTitle,
    ]
      .map((s) => s.metadata.url)
      .sort(),
  );
});

test('a dated bulletin leads an archive, method explainer and regional excerpt during multi-year research', () => {
  const query = '国家统计局 2025 2024 统计公报 主要工业产品产量';
  const candidates = snippets(query, [
    {
      url: 'https://example.gov.cn/release',
      title: '全国年度统计公报 - 统计局',
      content: '2025年 2026-02-01 2024年 2025-02-01 2023年 2024-02-01',
    },
    hit('https://example.gov.cn/methods', '主要工业产品产量是如何统计和发布的'),
    hit('https://region.gov.cn/release', '2025年1-6月某地区工业产品产量'),
    hit(
      'https://example.gov.cn/release/2025',
      '中华人民共和国2025年国民经济和社会发展统计公报',
    ),
  ]);
  const ranked = rankSnippets(candidates, [0.64, 1, 0.59, 0.31], true);
  assert.equal(ranked[0], candidates[3]);
  assert.equal(ranked.at(-1), candidates[0]);
  const enquiry = snippets('统计年报 2025 产业统计', [
    hit(
      'https://association.example/call',
      '关于报送 2025年企业统计年报的通知',
    ),
    hit('https://association.example/report', '2025年企业统计年报'),
  ]);
  assert.equal(rankSnippets(enquiry, [1, 0.77], true)[0], enquiry[1]);
});

test('footer-only sites, script stubs and lone forum questions give way to even very short verified content', async () => {
  const post = '谁知道电池企业招标采购公告从哪里查看';
  const footer =
    '版权所有: 行业数据站 联系我们 服务条款 网站地图\n地址: 某市行政大道100号\nICP备12345678号-1\n网站标识码111222333';
  const records = [
    ['全国年度统计公报', footer],
    [
      '企业查询平台',
      '企业报告样例\n关于我们\n用户协议隐私政策\n扫码下载APP\n客服电话热线：400-123-1234\n' +
        footer,
    ],
    [
      '2025年电池设备行业简报',
      '您的浏览器禁用了JavaScript，请解除该禁用。\n2025年电池设备行业简报',
    ],
    [
      post,
      '论坛首页 > 交流 > 帖子正文\n2025-01-11 12:34:56\n' +
        post +
        '\n郑重声明：观点仅代表用户。',
    ],
    [post, post + '\n回复：可在招标平台的中标结果栏目检索。'],
    ['电池产量', '电池产量同比增长 5%。\n' + footer],
    ['电池产量', '项目 | 2025 | 2024\n电池 | 11 | 9\n' + footer],
    ['电池产量', '请启用 JavaScript\n上半年电池产量提高 2%。'],
  ].map(([title, content], id) => ({
    content: '[网页 第 1 段]\n' + content,
    metadata: {
      title,
      query: '电池 产量 统计',
      url: 'https://site.example/' + id,
      evidenceType: 'excerpt',
    },
  }));
  assert.deepEqual(
    records.filter((s) => !unusablePage(s)).map((s) => s.metadata.url),
    records.slice(4).map((s) => s.metadata.url),
  );
});

test('a publication end marker cannot hide an amended footnote or a distinct wrapper', () => {
  const title = '新兴产业协会发布2025年区域动力电池生产情况报告';
  const text =
    '区域协会发布的生产统计显示，2025 年动力电池产量同比增长了百分之十五。\n统计范围包括本地企业和外地企业在本地设立的生产基地，不含境外产量。';
  const source = (id, content) => ({
    content,
    metadata: {
      title,
      query: '2025年 动力电池 产量',
      url: 'https://site.example/' + id,
      evidenceType: 'excerpt',
    },
  });
  const wrapper =
    '用户登录\n返回首页\n' +
    title +
    '\n2025-01-10 12:34:56 出处：编辑部 作者：李某 编辑：唐某\n分享\n';
  const footer = '\n【本文结束】请注明出处\n相关推荐\n行业新闻';
  const records = [
    source(1, text),
    source(2, wrapper + text + footer),
    source(3, wrapper + text + '\n补充说明：修订后的口径有变。' + footer),
    source(4, wrapper + text + footer + '\n表注：仅含样本企业。'),
    source(5, wrapper + text + footer),
  ];
  assert.deepEqual(
    records.filter(uniqueArticle()).map((s) => s.metadata.url),
    records.slice(0, 4).map((s) => s.metadata.url),
  );
});

test('shared embed headlines, leads and numbers do not merge reversed relationships', () => {
  const title = '研究团队发布街区温度变化对比及同期对照结果';
  const lead = title + '\n在本研究的同一组观测记录中，';
  const source = (path, body) => ({
    metadata: {
      title,
      url: 'https://example.org/report' + path,
      query: '街区温度',
      evidenceType: 'excerpt',
    },
    content: lead + body,
  });
  const embed = source('/embed', '甲比乙高 3 度。');
  assert.equal(isEmbeddedPreview(embed, [source('', '甲比乙高 3 度。')]), true);
  assert.equal(
    isEmbeddedPreview(embed, [source('', '乙比甲高 3 度。\n本期补充了观测时段。')]),
    false,
  );
});

test('copies skipped during ranked selection remain available from cache for the same query', async (t) => {
  const parent = 'https://example.org/article';
  const embed = parent + '/embed';
  const mirror = 'https://mirror.example/article';
  let urls = [parent, embed, mirror];
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: urls.map((url) => hit(url)) }),
  );
  const read = t.mock.method(Scraper, 'scrape', async () => ({
    title: 'Study',
    content: 'The measured value was 10 percent.',
  }));
  const task = { ...input(), queries: ['measured'] };
  const search = async () =>
    (await executeSearch(task)).map((x) => x.metadata.url);
  assert.deepEqual(await search(), [parent]);
  for (const url of [embed, mirror]) {
    urls = [url];
    assert.deepEqual(await search(), [url]);
    assert.deepEqual(await search(), []);
  }
  assert.equal(read.mock.callCount(), 3);
  clearOriginals(task.session);
});

test('a failed later wave leaves earlier selections undelivered and available for retry', async (t) => {
  const url = 'https://example.org/study';
  let paths = ['', '/empty', '/empty2', '/broken'];
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: paths.map((path) => hit(url + path)) }),
  );
  let mainReads = 0;
  t.mock.method(Scraper, 'scrape', async (target) => {
    if (target.endsWith('/broken')) throw new Error('OpenAI vision failed');
    if (target !== url) return { title: '', content: '' };
    mainReads++;
    return { title: 'Original', content: 'The measured amount was 12.' };
  });
  const task = { ...input(), queries: ['measured'] };
  await assert.rejects(executeSearch(task), /OpenAI vision failed/);
  paths = [''];
  assert.equal((await executeSearch(task))[0].metadata.url, url);
  assert.equal(mainReads, 1);
  clearOriginals(task.session);
});

test('a visible paper abstract survives when references dominate the page', () => {
  const note =
    'We compared 141 participating workplaces with 12 control sites. An increase in worker satisfaction did not establish a change in production.';
  const part =
    '<section data-title="Abstract"><h2>Abstract</h2><p>' +
    note +
    '</p></section>';
  const refs =
    '<section><h2>References</h2>' +
    Array.from(
      { length: 60 },
      (_, i) =>
        '<p>Reference ' +
        i +
        ' on cooperation, work and income. This is a different study with many participants, a long title and detailed sources.</p>',
    ).join('') +
    '</section>';
  const get = (body) =>
    extractHtmlSource(
      '<html><head><title>Study results</title><meta name="description" content="Untrusted metadata"></head><body><main><article>' +
        body +
        refs +
        '</article></main></body></html>',
      'https://example.org/study',
    ).content;
  const text = get(part);
  assert.ok(text.includes(note));
  assert.equal(text.split(note).length, 2);
  assert.ok(text.includes('Reference 59'));
  for (const hidden of [
    '<aside>' + part + '</aside>',
    '<div hidden>' + part + '</div>',
    '<div aria-hidden="true">' + part + '</div>',
  ]) {
    const content = get(hidden);
    assert.ok(!content.includes(note));
    assert.ok(!content.includes('Untrusted metadata'));
  }
});

test('long articles retain the tail and quality searches reopen a different paragraph without downloading it twice', async (t) => {
  const url = 'https://example.org/paper';
  const blocks = Array.from(
    { length: 800 },
    (_, i) =>
      '<p>Enrollment methods ' +
      i +
      '. ' +
      'Participants received questionnaires. '.repeat(13) +
      '</p>',
  );
  const paper = extractHtmlSource(
    '<main>' +
      blocks.join('') +
      '<p>Late attrition measured at 84.2 percent.</p></main>',
    url,
  );
  assert.ok(paper.content.indexOf('Late attrition') > 360000);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: [hit(url)] }),
  );
  const read = t.mock.method(Scraper, 'scrape', async () => paper);
  const task = { ...input(), mode: 'quality' };
  const search = (q) => executeSearch({ ...task, queries: [q] });
  const [first] = await search('Enrollment');
  assert.match(first.content, /Late attrition measured at 84\.2/);

  assert.deepEqual(await search('Late attrition'), []);
  assert.equal(read.mock.callCount(), 1);
  assert.doesNotMatch(
    JSON.stringify(task.session.getAllBlocks()),
    /Late attrition measured at 84\.2/,
  );
  task.session.emit('end', {});
});

test('explicit links and search share the same task-local original even while the first read is pending', async (t) => {
  const url = 'https://example.org/paper.pdf';
  const content = [
    ...Array.from(
      { length: 20 },
      (_, i) =>
        '[PDF 第 ' +
        (i + 1) +
        ' 页]\nEnrollment methods ' +
        i +
        '. ' +
        'Participants received questionnaires. '.repeat(13),
    ),
    '[PDF 第 21 页]\nLate attrition measured at 84.2 percent.',
    '[PDF 第 22 页]\n[OCR 待核]\nUnclear transcript 2397',
  ].join('\n\n');
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: [hit(url)] }),
  );
  let finish;
  const read = t.mock.method(
    Scraper,
    'scrape',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const task = { ...input(), mode: 'quality', question: 'Enrollment' };
  const explicit = scrapeURL.execute({ urls: [url] }, task);
  const search = executeSearch({ ...task, queries: ['Late attrition'] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(read.mock.callCount(), 1);
  finish({ title: 'Study', content });
  const first = (await explicit).results[0];
  const second = (await search)[0];
  assert.equal(first.content, content);
  assert.ok(!second || second.content === content);
  assert.equal(read.mock.callCount(), 1);
  clearOriginals(task.session);
});

test('a quality report exhausts fallback candidates after a second failure and retries only inaccessible pages once', async (t) => {
  const url = (n) => 'https://example.org/read/' + n;
  t.mock.method(globalThis, 'fetch', async (req) =>
    Response.json({
      results:
        req.searchParams.get('q') === 'measured'
          ? Array.from({ length: 15 }, (_, i) => hit(url(i), 'Report ' + i))
          : [hit(url(5)), hit(url(6))],
    }),
  );
  const counts = new Map();
  const read = t.mock.method(Scraper, 'scrape', async (target) => {
    const times = (counts.get(target) ?? 0) + 1;
    counts.set(target, times);
    if (target === url(5) && times === 1)
      throw new DOMException('late', 'TimeoutError');
    if (target === url(6)) return { title: '', content: '' };
    return {
      title: 'Original',
      content:
        'The measured amount was ' +
        (50 + Number(target.split('/').at(-1))) +
        ' percent.',
    };
  });
  const task = { ...input(), mode: 'quality' };
  const search = (q) => executeSearch({ ...task, queries: [q] });
  const records = await search('measured');
  assert.equal(records.length, 6);
  assert.equal(read.mock.callCount(), 8);
  assert.equal(records.at(-1).metadata.url, url(7));
  assert.equal((await search('amount'))[0].metadata.url, url(5));
  assert.deepEqual(await search('percent'), []);
  assert.equal(counts.get(url(5)), 2);
  assert.equal(counts.get(url(6)), 2);
  assert.equal(read.mock.callCount(), 10);
  task.session.emit('error', {});
});

test('unreadable pages do not grow the quality download budget and non-report reads retain no original', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      results: Array.from({ length: 30 }, (_, i) =>
        hit('https://example.org/' + i),
      ),
    }),
  );
  const read = t.mock.method(Scraper, 'scrape', async () => ({
    title: 'Just a moment...',
    content: 'challenge',
  }));
  assert.deepEqual(await executeSearch({ ...input(), mode: 'quality' }), []);
  assert.equal(read.mock.callCount(), 12);
  read.mock.mockImplementation(async () => ({
    title: 'Record',
    content: 'Measured quantity 112.',
  }));
  const task = { ...input(), mode: 'quality', report: false };
  const [record] = await executeSearch(task);
  assert.equal(record.content, 'Measured quantity 112.');
});

test('a complete web PDF scan scopes known omissions without declaring a truncated document complete', async () => {
  const source = snippets('results', [
    hit('https://example.org/results.pdf'),
  ])[0];
  const base = {
    totalPages: 6,
    scannedPages: 6,
    readablePages: 5,
    errors: [],
    emptyPages: [1],
    damagedPages: [3],
    ocr: [{ page: 3, status: 'ok' }],
    vision: [{ page: 4, status: 'limit' }],
  };
  const read = (pdf) =>
    readEvidence(source, async () => ({
      title: 'Results',
      content: '[PDF 第 5 页]\nResults for 2025',
      pdf,
    }));
  const article = await read(base);
  assert.equal(article.metadata.pdfPartial, true);
  assert.deepEqual(article.metadata.pdfExcludedPages, [1, 3, 4]);
  for (const patch of [
    { truncated: 'characters' },
    { scannedPages: 5 },
    { errors: [{ page: 2, reason: 'timeout' }] },
    { readablePages: 4 },
    { emptyPages: [0] },
  ]) {
    const item = await read({ ...base, ...patch });
    assert.equal(item.metadata.pdfPartial, true);
    assert.equal(item.metadata.pdfExcludedPages, undefined);
  }
});

test('a previously unrelated page can answer a new question without another download', async (t) => {
  const url = 'https://example.org/record';
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ results: [hit(url)] }),
  );
  const read = t.mock.method(Scraper, 'scrape', async () => ({
    title: 'Original',
    content: 'The measured amount was 50 percent.',
  }));
  const task = { ...input(), mode: 'quality' };
  const search = (q) => executeSearch({ ...task, queries: [q] });
  assert.deepEqual(await search('geothermal'), []);
  const recovered = await search('amount');
  assert.equal(recovered[0].metadata.url, url);
  assert.deepEqual(await search('measured'), []);
  assert.equal(read.mock.callCount(), 1);
});

test('quality extraction preserves a visible qualification inside an article when readability excludes its CSS class', () => {
  const note = '退出试验的街区并未纳入对照，缺失比例为27%。';
  const html =
    '<main><article><h1>降温实验</h1><p>' +
    '每个监测站对照温度，每天记录相应温度，监测显示部分样本温度较低。'.repeat(
      80,
    ) +
    '</p><section class="sidebar"><p>' +
    note +
    '</p></section>' +
    '<script>fake1</script><p style="display: none;">fake2</p>' +
    '<div style="visibility:hidden">fake3</div><nav>fake4</nav></article></main>';
  const { content } = extractHtmlSource(
    html,
    'https://example.org/paper',
    true,
  );
  assert.equal(content.split(note).length, 2);
  assert.doesNotMatch(content, /fake/);
});

test('complete bodies preserve late qualifiers in short originals', async () => {
  const item = {
    metadata: { title: '热暴露', url: 'https://example.org/heat' },
    content: '',
  };
  const content = '路面观测。'.repeat(110) + '\n' + '风速限制。'.repeat(30);
  const read = async () => ({ title: '热暴露', content });
  assert.equal((await readEvidence(item, read)).content, content);
});

test('identical search snippets cannot hide a different original when the first URL fails', () => {
  const excerpt = '同一统计公报由不同机构发布。'.repeat(12);
  const copy = (url) => ({ ...hit(url), content: excerpt });
  const candidates = snippets('统计公报', [
    copy('https://one.example/a'),
    copy('https://two.example/b'),
  ]);
  assert.equal(candidates.length, 2);
  assert.deepEqual(mixSources([candidates], 3, new Set(), true), candidates);
});
