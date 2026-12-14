// Run after pnpm build. Default: isolated SQLite, local model fixture and an uploaded text.
// --live deliberately uses the specified model on a running Vane instance.
import { requestVane, timeoutEnv } from './client-http.mjs';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readChatStream, answerText } from '../src/lib/hooks/chatStream.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';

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
              '2024年样本市场销售额为100亿元[1]。\n\n',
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
  const result = props.decisions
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
              { sectionIndex: 1, sourceIndex: 1, quote: fixtureText, gap: '' },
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
                },
              ],
              forecast: fixtureForecast,
            }
          : {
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
    const res = await post('/api/chat', {
      message: {
        ...ids,
        content: '仅基于上传文件，做三情景市场规模预测。',
      },
      deepResearch: true,
      optimizationMode: 'speed',
      files: [files[0].fileId],
      chatModel,
      sources: ['web'],
    });
    const blocks = await readChatStream(
      res,
      [],
      () => {},
      () => {},
    );
    const sources = blocks.find((b) => b.type === 'source').data;
    assert.equal(sources[0].metadata.fileId, files[0].fileId);
    assert.equal(sources.length, 1);
    const text = answerText(blocks);
    assert.ok(text.includes('100亿元[1]') && text.includes('121 亿元'));
    const code = text.split('```echart')[1]?.split('```')[0];
    assert.ok(code && parseChart(code, sources).data);
    const traceId = res.headers.get('x-vane-trace-id');
    assert.ok(traceId);
    const read = (name) =>
      readFile(join(dir, 'data', 'traces', traceId, name), 'utf8');
    const summary = JSON.parse(await read('run.json'));
    assert.equal(summary.status, 'completed');
    assert.equal(summary.writeErrors, 0);
    assert.equal(summary.modelCalls, 5);
    assert.equal(await read('answer.md'), text);
    assert.deepEqual(JSON.parse(await read('sources.json')), sources);
    const events = await read('events.jsonl');
    assert.ok(
      events.includes('report.forecast') && events.includes('model.response'),
    );
    assert.ok(!events.includes('fixture-only'));
    const pdf = await post('/api/report', ids);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(bytes.toString('ascii', 0, 5), '%PDF-');
    assert.equal(calls.filter((p) => p === '/v1/chat/completions').length, 5);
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
    assert.equal((await saved())[0].optimizationMode, 'deepResearch');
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
        !result.responseBlocks.some((b) => b.type === 'text'),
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
