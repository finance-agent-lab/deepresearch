// Run after pnpm build. Default: isolated SQLite, local model fixture and an uploaded text.
// --live deliberately uses the specified model on a running Vane instance.
import { requestVane, timeoutEnv } from './client-http.mjs';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readChatStream, answerText } from '../src/lib/hooks/chatStream.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

const live = process.argv.includes('--live');
const model = live ? process.env.OPENAI_CHAT_MODEL : 'gpt-6.2-sol';
const chatModel = { providerId: 'env-openai', key: model };
const fixtureText = '2024年样本市场销售额为100亿元。';
const fixtureForecast = {
  scope: '样本行业',
  sourceIndex: 1,
  quote: fixtureText,
  baseYear: 2024,
  endYear: 2026,
  baseValue: 100,
  unit: '亿元',
  method: 'growth',
  scenarios: [0, 10, 20].map((growthPct) => ({
    growthPct,
    priceGrowthPct: null,
    rationale: '样本需求增长假设',
  })),
};
const calls = [];
const resumeDraft = Promise.withResolvers();
let failure = '';
const endpoint = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  calls.push(req.url);
  const json = (payload, status = 200) =>
    res
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify(payload));
  if (!body) return json({ error: 'unexpected search request' }, 500);
  const request = JSON.parse(body);
  assert.equal(request.model, model);
  assert.equal(request.store, false);
  if (req.url === '/v1/responses') {
    assert.equal(request.tool_choice, 'required');
    assert.deepEqual(
      request.tools.map((t) => t.name),
      ['uploads_search'],
    );
    assert.ok(request.tools.every((t) => t.strict));
    return json({
      object: 'response',
      status: 'completed',
      model,
      output: [
        {
          type: 'function_call',
          name: 'uploads_search',
          call_id: 'call_1',
          arguments: JSON.stringify({ queries: ['样本年度销售额'] }),
        },
      ],
    });
  }
  if (req.url !== '/v1/chat/completions') {
    res.writeHead(400).end();
    return;
  }
  if (request.stream) {
    await resumeDraft.promise;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const normal = request.messages.some((m) =>
      m.content?.includes('附件的销售额是多少'),
    );
    const chunks =
      failure === 'audit'
        ? ['## 市场规模\n\n市场销售额为999亿元[99]。']
        : normal
          ? ['样本销售额为100亿元[1]。']
          : [
              '## 市场规模\n\n',
              '2024年样本市场销售额为100亿元[1]。这项观测可以作为条件测算的起点，但它只描述样本，缺少同期总体抽样框架，不能把样本份额外推到全国。需要先核实样本边界和口径，再讨论哪些变化来自需求、哪些来自价格。\n\n',
              '各情景只改变假设的增长路径。如果增长来自单价提升而销量停滞，收入上升便不足以证明用户扩大。反过来，降价也可能抵消新增销量。下一期应比较同一客户群的购买数量和平均支付价格，验证原来的判断是否仍然成立。\n\n',
              '[[VANE_FORECAST]]',
            ];
    for (const content of chunks) {
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          }) +
          '\n\n',
      );
    }
    if (failure !== 'stream')
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          }) +
          '\n\n',
      );
    res.end('data: [DONE]\n\n');
    return;
  }
  const schema = request.response_format.json_schema;
  assert.equal(schema.strict, true);
  const props = schema.schema.properties;
  if (props.decisions && failure === 'decision')
    return json({ error: { message: 'fixture-private-secret' } }, 429);
  const result = props.figures
    ? { figures: [] }
    : props.chapterChecks
      ? {
          edits: [],
          notes: ['同一口径下的条件测算。'],
          integration: null,
          contrast: null,
          evidenceChecks: [
            {
              id: 1,
              line: 3,
              claim: '样本市场销售额为100亿元',
              quote: fixtureText,
            },
          ],
          blockers: [],
          chapterChecks: [
            {
              line: 3,
              finding: '基期取自样本',
              argument: {
                judgment: '不能把样本份额外推到全国',
                reason: '如果增长来自单价提升而销量停滞',
                challenge: '降价也可能抵消新增销量',
              },
              finance: {
                verdict: 'supported',
                sourceIndex: 1,
                page: 0,
                quote: fixtureText,
                basis: '仅为附件样本年销售额',
                reversal: '对照实际购买量与样本价格',
              },
              limitation: '覆盖范围不完整',
              treatment: 'analysis',
              interpretationLine: 5,
              interpretation: '区分单价与购买量',
            },
          ],
        }
      : props.decisions
        ? {
            decisions: [
              { index: 1, role: 'support', quote: fixtureText, anchors: [] },
            ],
          }
        : props.classification
          ? {
              classification: {
                skipSearch: false,
                personalSearch: true,
                academicSearch: false,
                discussionSearch: false,
                showStockWidget: false,
                showCalculationWidget: false,
                showWeatherWidget: false,
              },
              standaloneFollowUp: '附件的销售额是多少',
            }
          : props.coverage
            ? {
                coverage: [
                  {
                    sectionIndex: 1,
                    sourceIndex: 1,
                    quote: fixtureText,
                    gap: '',
                  },
                ],
                ...(props.queries ? { queries: [] } : {}),
              }
            : props.facts
              ? {
                  facts: [
                    {
                      subject: '样本',
                      metric: '销售额',
                      sourceIndex: 1,
                      passageIndex: 1,
                      sectionIndex: 1,
                      role: 'supporting',
                    },
                  ],
                  forecast: fixtureForecast,
                  synthesis: {
                    answer: '只能进行条件测算',
                    tension: '缺少全行业抽样',
                    chapters: [
                      {
                        sectionIndex: 1,
                        finding: '存在样本基期',
                        explanation: '样本覆盖有限',
                        challenge: '量价背离',
                        implication: '需要客户明细',
                        sourceIndices: [1],
                      },
                    ],
                  },
                }
              : {
                  design: {
                    question: '如何判断样本市场增长？',
                    scope: '仅看附件',
                    method: 'industry',
                    chapters: [
                      {
                        question: '什么可以当作基期？',
                        comparison: '同一样本',
                        alternative: '价格变化',
                        evidence: '基期记录',
                        query: '样本行业',
                      },
                    ],
                  },
                  topic: '样本',
                  market: '市场规模',
                  industry: '样本行业',
                  filings: [],
                  checks: [],
                  sections: ['市场规模'],
                  forecastRequested: true,
                };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: JSON.stringify(result) },
          finish_reason: 'stop',
        },
      ],
    }),
  );
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
let app, dir;
let base = process.env.VANE_TEST_URL || 'http://127.0.0.1:3000';
async function offlinePage(browser, chatId) {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(base + '/')
      ? route.continue()
      : route.abort(),
  );
  await page.goto(base + '/c/' + chatId);
  return page;
}
async function post(path, payload) {
  const form = payload instanceof FormData;
  const response = await requestVane(base + path, {
    method: 'POST',
    redirect: 'error',
    headers: form ? {} : { 'Content-Type': 'application/json' },
    body: form ? payload : JSON.stringify(payload),
  });
  assert.ok(response.ok, path + ' HTTP ' + response.status);
  return response;
}
try {
  if (live) {
    assert.ok(model, 'Set OPENAI_CHAT_MODEL to the exact configured model ID');
    const res = await post('/api/search', {
      query:
        '请写一份简短的中国新能源汽车行业研究报告，控制在800字。检索2024年度中汽协销量与比亚迪年度报告，区分全行业销量和公司披露的收入、现金流。注明原始出处、证据缺口和风险。无需图表。',
      chatModel,
      sources: ['web'],
      optimizationMode: 'balanced',
    });
    const { message, sources } = await res.json();
    assert.ok(message?.length > 100 && sources?.length);
    const ids = Array.from(message.matchAll(/\[(\d+)\]/g), (match) =>
      Number(match[1]),
    );
    assert.ok(
      ids.length && ids.every((id) => sources[id - 1]),
      'No citations or invalid source index',
    );
    const count = sources.filter(
      (s) => s.metadata.evidenceType === 'excerpt',
    ).length;
    console.log({
      model,
      characters: message.length,
      sources: sources.length,
      excerpts: count,
      cited: [...new Set(ids)],
    });
    assert.ok(count, 'No original excerpts');
  } else {
    const mock = 'http://127.0.0.1:' + (await listen(endpoint));
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise((resolve) => reservation.close(resolve));
    base = 'http://127.0.0.1:' + port;
    dir = await mkdtemp(join(tmpdir(), 'vane-report-'));
    app = spawn(
      process.execPath,
      [
        '--import',
        new URL('./offline-openai.mjs', import.meta.url).href,
        process.env.VANE_STANDALONE_SERVER ||
          '.next/standalone/apps/web/server.js',
      ],
      {
        stdio: 'inherit',
        env: {
          ...timeoutEnv(),
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DATA_DIR: dir,
          HOSTNAME: '127.0.0.1',
          PORT: String(port),
          VANE_TRACE: '1',
          NEXT_TELEMETRY_DISABLED: '1',
          OPENAI_BASE_URL: 'https://api.openai.com/v1',
          OPENAI_API_KEY: 'fixture-only',
          OPENAI_CHAT_MODEL: model,
          SEARXNG_API_URL: mock,
        },
      },
    );
    for (let i = 0; i < 100; i++) {
      assert.equal(app.exitCode, null, 'App exited');
      if ((await requestVane(base + '/api/providers').catch(() => null))?.ok)
        break;
      await delay(250);
    }
    // Exercise the production bundle, which loads file handling and web
    // PDF dependencies in the same Next.js server process.
    const probe = new jsPDF();
    probe.addPage();
    probe.text('Electricity Market', 10, 20);
    const upload = new FormData();
    upload.set(
      'files',
      new File([probe.output('arraybuffer')], 'sample.pdf', {
        type: 'application/pdf',
      }),
    );
    const probeResult = await (await post('/api/uploads', upload)).json();
    assert.equal(probeResult.files[0].pdf.readablePages, 1);
    assert.equal(probeResult.files[0].pdf.totalPages, 2);
    assert.deepEqual(probeResult.files[0].pdf.emptyPages, [1]);
    upload.set(
      'files',
      new File([new jsPDF().output('arraybuffer')], 'blank.pdf', {
        type: 'application/pdf',
      }),
    );
    const blank = await requestVane(base + '/api/uploads', {
      method: 'POST',
      body: upload,
    });
    assert.equal(blank.status, 422);
    assert.match((await blank.json()).message, /视觉识别/);
    const form = new FormData();
    form.set(
      'files',
      new File([fixtureText], '样本.txt', { type: 'text/plain' }),
    );
    const { files } = await (await post('/api/uploads', form)).json();
    assert.equal(files.length, 1);
    assert.deepEqual(calls, [], 'upload must not call a model');
    const ids = { chatId: crypto.randomUUID(), messageId: crypto.randomUUID() };
    // Never hang if a server regression starts buffering the entire stream.
    const release = setTimeout(resumeDraft.resolve, 45_000).unref();
    const res = await post('/api/chat', {
      message: {
        ...ids,
        content: '仅基于上传文件，做三情景市场规模预测。',
      },
      // A legacy budget without an opt-out still takes the full research path.
      optimizationMode: 'speed',
      files: [files[0].fileId],
      chatModel,
      sources: ['web'],
    });
    // Reconnect while the local writer is paused. The real session must
    // replay its stage without pretending the draft is ready for download.
    const preview = await chromium.launch({ headless: true });
    try {
      const page = await offlinePage(preview, ids.chatId);
      const status = page
        .getByRole('status')
        .filter({ hasText: '正在撰写报告' });
      await status.waitFor();
      assert.match(await status.textContent(), /第 1 组，共 1 组/);
      const timeline = page.getByRole('list', { name: '执行时间线' });
      await timeline.waitFor();
      assert.match(await timeline.innerText(), /撰写报告/);
      const agenda = timeline.getByRole('button', { name: /分析问题/ });
      await agenda.click();
      assert.match(await timeline.innerText(), /如何判断样本市场增长/);
      await agenda.click();
      assert.equal(
        await page.getByRole('button', { name: /选择研究模式/ }).count(),
        0,
      );
      await page
        .getByRole('button', { name: /正在撰写报告.*收起执行时间线/ })
        .click();
      await timeline.waitFor({ state: 'hidden' });
      assert.ok(await status.isVisible());
      assert.equal(
        await page
          .locator('button', { hasText: /导出 Markdown|导出研报 PDF/ })
          .count(),
        0,
      );
      assert.equal(await page.getByText('审稿意见').count(), 0);
      const pending = await requestVane(base + '/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ids),
      });
      assert.equal(pending.status, 404);
    } finally {
      clearTimeout(release);
      resumeDraft.resolve();
      await preview.close();
    }
    const progress = [];
    const blocks = await readChatStream(
      res,
      [],
      () => {},
      () => {},
      (event) => progress.push(event),
    );
    assert.deepEqual(
      progress.map((p) => p.stage),
      ['evidence', 'figures', 'draft', 'review', 'publish'],
    );
    assert.ok(!blocks.some((b) => ['progress', 'heartbeat'].includes(b.type)));
    const sources = blocks.find((b) => b.type === 'source').data;
    assert.equal(sources[0].metadata.fileId, files[0].fileId);
    assert.equal(sources.length, 1);
    const text = answerText(blocks);
    assert.ok(text.includes('100亿元[1]') && text.includes('121 亿元'));
    const review = blocks.find((b) => b.type === 'reportReview')?.data;
    assert.match(review, /终审通过/);
    const markdown = reportMarkdown(text, sources);
    assert.ok(markdown.startsWith(text));
    assert.match(markdown, /\[1\]\*\* 样本\.txt/);
    assert.ok(!markdown.includes(files[0].fileId));
    const code = text.split('```echart')[1]?.split('```')[0];
    assert.ok(code && parseChart(code, sources).data);
    const traceId = res.headers.get('x-vane-trace-id');
    assert.ok(traceId);
    const read = (name) =>
      readFile(join(dir, 'data', 'traces', traceId, name), 'utf8');
    const summary = JSON.parse(await read('run.json'));
    assert.equal(summary.status, 'completed');
    assert.equal(summary.writeErrors, 0);
    assert.equal(summary.modelCalls, 7);
    assert.equal(await read('answer.md'), text);
    assert.equal(await read('report.md'), markdown);
    await assert.rejects(read('report-review.md'), { code: 'ENOENT' });
    assert.doesNotMatch(markdown, /报告评审记录|终审通过/);
    assert.deepEqual(JSON.parse(await read('sources.json')), sources);
    const events = await read('events.jsonl');
    assert.ok(
      events.includes('report.forecast') && events.includes('model.response'),
    );
    assert.ok(!events.includes('fixture-only'));
    const pdf = await post('/api/report', ids);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.toString('ascii', 0, 5), '%PDF-');
    const { verifyReportLinks } = await import('./report-links.mjs');
    await verifyReportLinks(dir, post);
    assert.equal(calls.filter((p) => p === '/v1/chat/completions').length, 7);
    assert.equal(calls.filter((p) => p === '/v1/embeddings').length, 0);
    const trace = events
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row));
    assert.equal(
      trace.find((e) => e.name === 'report.research.start').data.mode,
      'quality',
    );
    assert.equal(
      trace.find((e) => e.name === 'report.gaps').data.coverage[0].quote,
      fixtureText,
    );
    const saved = async () =>
      (await (await requestVane(base + '/api/chats/' + ids.chatId)).json())
        .messages;
    const restored = (await saved())[0];
    assert.equal(restored.optimizationMode, 'deepResearch');
    assert.equal(
      restored.responseBlocks.find((b) => b.type === 'reportReview')?.data,
      review,
    );
    const replay = await readChatStream(
      await post('/api/reconnect/' + restored.backendId, {}),
      [],
      () => {},
      () => {},
    );
    assert.equal(answerText(replay), text);
    assert.equal(replay.find((b) => b.type === 'reportReview')?.data, review);
    // On a narrow screen the review stays in the conversation. The report
    // download uses the original text and citations without another model call.
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await offlinePage(browser, ids.chatId);
      // Restored conversations start compact. Keyboard users can reopen
      // research steps without needing an active connection to the model.
      const traceButton = page.getByRole('button', { name: /研究完成.*用时/ });
      await traceButton.waitFor();
      assert.equal(await traceButton.getAttribute('aria-expanded'), 'false');
      await traceButton.press('Enter');
      const timeline = page.getByRole('list', { name: '执行时间线' });
      await timeline.waitFor();
      const query = timeline.getByRole('button', { name: /检索附件/ });
      await query.click();
      assert.equal(await query.getAttribute('aria-expanded'), 'true');
      assert.match(await timeline.innerText(), /完成回答/);
      assert.ok(
        await timeline.evaluate((el) => el.scrollWidth <= el.clientWidth),
      );
      await traceButton.click();
      await timeline.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: '1 个来源' }).click();
      const dialog = page.getByRole('dialog', { name: '检索资料与摘录' });
      await dialog.getByRole('heading', { name: '检索资料与摘录' }).waitFor();
      assert.match(await dialog.innerText(), /样本.txt/);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      const button = page.getByRole('button', {
        name: '导出 Markdown',
        exact: true,
      });
      const summary = page.locator('summary', { hasText: '审稿意见' });
      const panel = page.locator('details', { has: summary });
      for (const el of [button, summary]) {
        await el.scrollIntoViewIfNeeded();
        const rect = await el.boundingBox();
        assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 320);
      }
      assert.equal(await panel.getAttribute('open'), null);
      await summary.click();
      const notes = panel.locator('div');
      await notes.waitFor({ state: 'visible' });
      assert.equal(await notes.textContent(), review);
      await summary.click();
      assert.equal(await panel.getAttribute('open'), null);
      const downloadReport = async () => {
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          button.click(),
        ]);
        assert.match(download.suggestedFilename(), /\.md$/);
        return readFile(await download.path(), 'utf8');
      };
      const illustrated = await downloadReport();
      const definition = illustrated.match(
        /\[vane-figure-1\]: data:image\/png;base64,([A-Za-z0-9+/=]+)\s*$/,
      );
      assert.ok(
        definition,
        'expected a PNG reference at the end of the Markdown',
      );
      const png = Buffer.from(definition[1], 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), 1560);
      assert.equal(png.readUInt32BE(20), 680);
      const body = illustrated.slice(0, definition.index);
      assert.match(body, /!\[.+\]\[vane-figure-1\]/);
      const original = '```echart' + code + '```';
      const [before, after] = markdown.split(original);
      assert.ok(
        body.startsWith(before) && body.trimEnd().endsWith(after.trimEnd()),
      );
      assert.ok(body.includes(original) && body.includes('<details>'));
      assert.doesNotMatch(body, /报告评审记录|终审通过/);
      // A blocked canvas must leave the original chart and all references intact.
      await page.evaluate(() => {
        HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
      });
      assert.equal(await downloadReport(), markdown);
      assert.equal(
        await page.getByRole('button', { name: '导出研报 PDF' }).count(),
        1,
      );
      await page.getByRole('button', { name: '导出已完成的回答' }).click();
      await button.nth(1).waitFor({ state: 'visible' });
      assert.equal(
        await page.locator('button', { hasText: /审稿|导出完整对话/ }).count(),
        0,
      );

      // Malicious review strings must be shown literally, and older reports
      // without a review block should still have their Markdown action.
      const hostile = '<img src="invalid">' + 'A'.repeat(400);
      let withReview = true;
      await page.route('**/api/chats/' + ids.chatId, async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        data.messages[0].responseBlocks = restored.responseBlocks.flatMap(
          (block) =>
            block.type !== 'reportReview'
              ? [block]
              : withReview
                ? [{ ...block, data: hostile }]
                : [],
        );
        await route.fulfill({ json: data });
      });
      await page.reload();
      await summary.click();
      assert.equal(await notes.textContent(), hostile);
      assert.equal(await panel.locator('img').count(), 0);
      assert.ok(await notes.evaluate((el) => el.scrollWidth <= el.clientWidth));
      withReview = false;
      await page.reload();
      await button.waitFor({ state: 'visible' });
      assert.equal(await summary.count(), 0);
      assert.equal(calls.filter((p) => p === '/v1/chat/completions').length, 7);
    } finally {
      await browser.close();
    }
    const ask = (content, deepResearch = false) => ({
      message: { chatId: ids.chatId, messageId: crypto.randomUUID(), content },
      optimizationMode: 'speed',
      deepResearch,
      files: [files[0].fileId],
      chatModel,
      sources: [],
    });
    const consume = async (payload) =>
      readChatStream(
        await post('/api/chat', payload),
        [],
        () => {},
        () => {},
      );
    const q = ask('仅看附件的销售额是多少？');
    const reply = await consume(q);
    assert.match(answerText(reply), /100亿元\[1\]/);
    assert.ok(!reply.some((b) => b.type === 'reportReview'));
    assert.equal(calls.filter((p) => p === '/v1/responses').length, 1);
    for (const scenario of ['decision', 'stream', 'audit']) {
      failure = scenario;
      const task =
        failure === 'audit'
          ? ask('仅看附件，做三情景市场规模预测。', true)
          : ask(q.message.content);
      const before = calls.length;
      await assert.rejects(
        consume(task),
        failure === 'audit' ? /核验/ : failure === 'stream' ? /中断/ : /额度/,
      );
      const result = (await saved()).find(
        (m) => m.messageId === task.message.messageId,
      );
      assert.equal(result.status, 'error');
      assert.ok(
        result.errorMessage &&
          !result.errorMessage.includes('fixture-private-secret'),
      );
      assert.ok(
        !result.responseBlocks.some(
          (b) => b.type === 'text' || b.type === 'reportReview',
        ),
        'unverified text saved',
      );
      if (failure === 'decision') assert.equal(calls.slice(before).length, 3);
      if (failure === 'audit') {
        const denied = await requestVane(base + '/api/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(task.message),
        });
        assert.equal(denied.status, 404);
      }
    }
    const before = calls.length;
    for (const [override, expected] of [
      [{ embeddingModel: { key: 'vane:keywords' } }, 400],
      [{ chatModel: { ...chatModel, key: 'qwen' } }, 400],
      [{ chatModel: { ...chatModel, providerId: 'lmstudio' } }, 400],
      [{ deepResearch: true }, 502],
    ]) {
      const result = await requestVane(base + '/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: '仅基于上传文件生成报告',
          sources: [],
          chatModel,
          ...override,
        }),
      });
      assert.equal(result.status, expected);
    }
    assert.equal(calls.length, before);
    assert.ok(!calls.some((path) => path.startsWith('/search')));
    console.log({
      model,
      requests: calls.length,
      sources: sources.length,
      characters: text.length,
      pdfBytes: bytes.length,
    });
  }
} finally {
  if (app?.exitCode === null) {
    app.kill('SIGTERM');
    await once(app, 'exit');
  }
  endpoint.close();
  if (dir) await rm(dir, { recursive: true, force: true });
}
