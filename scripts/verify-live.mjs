// Explicit, billable acceptance against the official API and an isolated production server.
// The inventory check and local server use the key. Test clients only talk to localhost.
import { requestVane, timeoutEnv } from '../apps/web/tests/client-http.mjs';
import assert from 'node:assert/strict';
import { timeouts } from '../apps/web/src/lib/config/timeouts.ts';
import {
  readChatStream,
  answerText,
} from '../apps/web/src/lib/hooks/chatStream.ts';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  access,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  environmentProvider,
  assertChatModel,
  OPENAI_BASE_URL,
  ENV_PROVIDER_ID,
} from '../apps/web/src/lib/config/openai.ts';

const root = resolve(import.meta.dirname, '..');
const server = join(root, 'apps/web/.next/standalone/apps/web/server.js');
await access(server);
const config = environmentProvider(process.env)?.config;
if (!config)
  throw new Error('Configure OPENAI_API_KEY before live verification');
const { chatModel, apiKey } = config;
const vision = assertChatModel(
  process.env.OPENAI_VISION_MODEL?.trim() || chatModel,
);
const search = process.env.SEARXNG_API_URL || 'http://127.0.0.1:4000';
const results = join(process.env.DATA_DIR || root, 'data/evaluations');
await mkdir(results, { recursive: true, mode: 0o700 });
const dir = await mkdtemp(join(results, 'acceptance-'));
console.log('Acceptance directory', dir);
const summary = {
  started: new Date().toISOString(),
  status: 'running',
  chatModel,
  vision,
  checks: [],
  runs: [],
};
const save = () =>
  writeFile(join(dir, 'acceptance.json'), JSON.stringify(summary, null, 2), {
    mode: 0o600,
  });
const pass = async (name, details = {}) => {
  summary.checks.push({ name, ...details });
  await save();
  console.log('PASS', name, details);
};
const reserve = createServer();
reserve.listen(0, '127.0.0.1');
await once(reserve, 'listening');
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
const base = 'http://127.0.0.1:' + port;
const env = {
  ...timeoutEnv(),
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(https?_proxy|all_proxy|no_proxy|node_extra_ca_certs|node_use_env_proxy|playwright_browsers_path)$/i.test(
        name,
      ),
    ),
  ),
  NEXT_TELEMETRY_DISABLED: '1',
  DATA_DIR: dir,
  OPENAI_CHAT_MODEL: chatModel,
  OPENAI_VISION_MODEL: vision,
  VANE_TEST_URL: base,
  VANE_TEST_OUTPUT: join(dir, 'vision'),
};
let app, child;
async function suite(file) {
  child = spawn(
    process.execPath,
    ['tests/' + file + '.mjs', ...(file === 'vision-smoke' ? ['--live'] : [])],
    { cwd: join(root, 'apps/web'), env, stdio: 'inherit' },
  );
  const [status] = await once(child, 'exit');
  assert.equal(status, 0, file + ' failed');
  await pass(file);
}
function citations(text, sources) {
  const ids = new Set(
    [...text.matchAll(/\[(\d+(?:\s*[,，、]\s*\d+)*)\]/g)].flatMap((m) =>
      m[1].split(/[,，、]/).map(Number),
    ),
  );
  assert.ok(
    ids.size && [...ids].every((i) => sources[i - 1]),
    'Invalid citations',
  );
  return [...ids];
}
async function web(deepResearch) {
  const query = deepResearch
    ? '请检索国家能源局和独立发布机构的原文，比较中国2024年全社会用电量与分产业用电结构。按下面三个标题写一份约800字的分析（含标题、标点与引注，不含空白，共600至1000字符）。以亿千瓦时为单位列出全年总量和同比增速，核对至少两个产业数据，每个产业名称后分别写出用电量并引用出处。区分全年与单月，解释仅凭产业用电增速能否推断AI算力的用电贡献。每一章给原文编号。年度数据引用国家能源局官网原文，另引用一家其他机构的网站，标明转载关系。不预测，不画图。\n## 全年规模与口径\n## 产业结构对照\n## 算力归因与证据缺口'
    : '联网查阅国家能源局公开原文，2024年全国全社会用电量全年总量为多少亿千瓦时？只用一句话，保留原始数值并标明来源编号。不要图表。';
  const response = await requestVane(base + '/api/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({
      chatModel: { providerId: ENV_PROVIDER_ID, key: chatModel },
      sources: ['web'],
      deepResearch,
      optimizationMode: deepResearch ? 'quality' : 'balanced',
      query,
    }),
  });
  const trace = response.headers.get('x-vane-trace-id');
  const { message, sources } = await response.json();
  if (!response.ok)
    throw new Error(
      'Search ' + trace + ' failed (' + response.status + '): ' + message,
    );
  assert.ok(trace && sources.length);
  assert.ok(
    sources.every(
      (s) =>
        s.metadata.evidenceType === 'excerpt' &&
        s.content?.trim() &&
        /^https?:\/\//.test(s.metadata.url),
    ),
  );
  const cited = citations(message, sources);
  const records = cited.map((i) => sources[i - 1]);
  const compact = (s) => s.replace(/[,，\s]/g, '');
  assert.match(compact(message), /98521亿千瓦时/);
  const host = (s) => new URL(s.metadata.url).hostname;
  const isAgency = (s) => /(^|\.)nea\.gov\.cn$/.test(host(s));
  assert.ok(
    records.some(
      (s) => isAgency(s) && /98521亿千瓦时/.test(compact(s.content)),
    ),
    'Missing original annual total from the NEA',
  );
  const domains = new Set(records.map(host));
  if (deepResearch) {
    assert.ok(
      records.some((s) => !isAgency(s)),
      'Need a second publisher website',
    );
    const chapters = message.split(/^#{2,6}\s+/m).slice(1);
    const titles = ['全年规模与口径', '产业结构对照', '算力归因与证据缺口'];
    const evidence = titles.map((title, i) => {
      assert.ok(
        chapters[i]?.split('\n')[0].includes(title),
        'Missing chapter ' + title,
      );
      return citations(chapters[i], sources).map((id) => sources[id - 1]);
    });
    assert.match(compact(chapters[0]), /98521亿千瓦时/);
    assert.match(chapters[0], /6\.8\s*[%％]/);
    assert.ok(
      evidence[0].some(
        (s) => isAgency(s) && /98521亿千瓦时/.test(compact(s.content)),
      ),
    );
    const matched = ['1357', '63874', '18348'].filter((value, i) => {
      const pattern = new RegExp(
        '第' +
          '一二三'[i] +
          '产业[^。；]{0,32}?(?<![0-9])' +
          value +
          '(?![0-9])',
      );
      return (
        pattern.test(compact(chapters[1])) &&
        evidence[1].some((s) => pattern.test(compact(s.content)))
      );
    });
    assert.ok(matched.length >= 2, 'Missing industry-level evidence');
    const length = message.replace(/\s/g, '').length;
    assert.ok(
      length >= 600 && length <= 1000,
      'Report length outside 600–1000: ' + length,
    );
    assert.doesNotMatch(message, /```echart/i);
  }
  await pass(deepResearch ? 'Deep Research' : 'Agent', {
    trace,
    characters: message.length,
    excerpts: sources.length,
    cited: [...cited],
    domains: [...domains],
  });
}

async function bridge() {
  // The lookup depends on joining an identifier across two intact documents.
  const records = Array.from(
    { length: 950 },
    (_, i) => 'BX' + String(1200 + i) + ' | Z' + String(3400 + i),
  );
  records[742] = 'LUMEN-7342 | ORCHID-5179';
  const form = new FormData();
  form.append(
    'files',
    new File(['蓝桉计划的唯一项目编号为 LUMEN-7342。'], '项目表.txt'),
  );
  form.append('files', new File([records.join('\n')], '清单.txt'));
  const upload = await requestVane(base + '/api/uploads', {
    method: 'POST',
    body: form,
    redirect: 'error',
  });
  assert.ok(upload.ok);
  const { files } = await upload.json();
  assert.equal(files.length, 2);
  const res = await requestVane(base + '/api/chat', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        chatId: crypto.randomUUID(),
        messageId: crypto.randomUUID(),
        content:
          '仅查附件。蓝桉计划的项目编号是什么？以完整项目编号为线索，跨文件找到清单中该编号所在行竖线右边的交付码。只写两个代码，各引用对应文件编号。',
      },
      files: files.map((f) => f.fileId),
      // The text restriction must prevail even when the web switch is on.
      sources: ['web'],
      deepResearch: false,
      optimizationMode: 'speed',
      chatModel: { providerId: ENV_PROVIDER_ID, key: chatModel },
    }),
  });
  const blocks = await readChatStream(
    res,
    [],
    () => {},
    () => {},
  );
  const answer = answerText(blocks);
  const sources = blocks.find((b) => b.type === 'source')?.data;
  assert.match(answer, /LUMEN-7342/);
  assert.match(answer, /ORCHID-5179/);
  const cited = citations(answer, sources);
  assert.ok(
    cited.every((i) =>
      files.some((f) => sources[i - 1].metadata.fileId === f.fileId),
    ),
  );
  function supportingFile(code, file) {
    const tail = answer.slice(answer.indexOf(code) + code.length);
    const marks = tail.match(
      /\[\d+(?:\s*[,，、]\s*\d+)*\](?:\s*\[\d+\])*/,
    )?.[0];
    assert.ok(marks, 'Missing file citation for ' + code);
    const source = citations(marks, sources)
      .map((i) => sources[i - 1])
      .find(
        (s) => s.metadata.fileId === file.fileId && s.content.includes(code),
      );
    assert.ok(source, 'Wrong file cited for ' + code);
    return source;
  }
  const parent = supportingFile('LUMEN-7342', files[0]);
  const joined = supportingFile('ORCHID-5179', files[1]);
  for (const s of [parent, joined])
    assert.equal(s.metadata.retrievalMethod, 'original');
  assert.notEqual(parent.metadata.fileId, joined.metadata.fileId);
  assert.equal(joined.content.trim(), records.join('\n'));
  await pass('Cross-file evidence', {
    trace: res.headers.get('x-vane-trace-id'),
    originals: 2,
  });
}

async function audit() {
  const traces = join(dir, 'data/traces');
  const kinds = new Set();
  for (const id of await readdir(traces)) {
    const read = (file) => readFile(join(traces, id, file), 'utf8');
    const run = JSON.parse(await read('run.json'));
    assert.equal(run.status, 'completed', id + ' failed');
    assert.equal(run.writeErrors, 0);
    const raw = await read('events.jsonl');
    assert.ok(!raw.includes(apiKey) && !raw.includes('data:image/'));
    const events = raw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const requests = events.filter((e) => e.name === 'model.request');
    assert.equal(requests.length, run.modelCalls);
    if (run.route === 'upload' && !requests.length) {
      assert.equal(
        events.filter((e) => e.name === 'upload.complete').length,
        1,
      );
      assert.ok(
        events
          .find((e) => e.name === 'upload.complete')
          .data.processed.every((f) => !f.visual),
      );
    }
    assert.ok(
      (requests.length > 0 || run.route === 'upload') &&
        events.filter((e) => e.name === 'model.response').length ===
          requests.length,
    );
    for (const {
      data: { kind, request },
    } of requests) {
      kinds.add(kind);
      assert.ok(
        ['completion', 'stream', 'research_tools', 'vision'].includes(kind),
      );
      assert.equal(request.model, kind === 'vision' ? vision : chatModel);
    }
    assert.ok(
      !events.some(
        (e) =>
          e.name === 'model.error' ||
          e.name.endsWith('.fallback') ||
          e.data?.fallback === true,
      ),
    );
    const event = (name) =>
      events.filter((e) => e.name === name).map((e) => e.data);
    const finish = event('report.research.end').at(-1);
    if (run.route === 'chat') {
      assert.equal(event('research.intent').length, 1);
      assert.equal(event('research.intent')[0].policy, 'local');
      assert.equal(event('search.candidates').length, 0);
      assert.ok(event('research.stop').at(-1)?.readable >= 2);
      assert.deepEqual(event('answer.audit').at(-1)?.issues, []);
    }
    const isReport = !!event('report.research.start').length;
    if (isReport) {
      assert.ok(finish && event('report.gaps').length);
      assert.ok(event('report.writer.end').length);
      assert.ok(event('report.rewrite').every((r) => r.accepted === true));
      assert.ok(
        event('report.group.end').every((g) => g.unresolved.length === 0),
      );
    }
    if (run.route === 'search') {
      assert.ok(
        event('search.ranked').length &&
          event('search.evidence').some(
            (e) => e.result?.metadata?.evidenceType === 'excerpt',
          ),
      );
      const request = JSON.parse(await read('request.json'));
      if (request.deepResearch) {
        assert.ok(isReport);
        assert.equal(event('report.research.start')[0].mode, 'quality');
        assert.equal(event('report.gaps').at(-1).coverage.length, 3);
      } else {
        assert.ok(
          event('research.round.end').length &&
            event('answer.audit').at(-1)?.issues.length === 0,
        );
      }
    } else {
      assert.equal(
        event('searxng.request').length,
        0,
        'Attachment-only work leaked to public search',
      );
    }
    summary.runs.push({
      id,
      route: run.route,
      durationMs: run.durationMs,
      calls: run.modelCalls,
      usage: run.usage,
      rounds: finish?.round ?? event('research.round.end').length,
      stop: finish?.stop,
      rewrites: event('report.rewrite').length,
    });
  }
  for (const kind of ['completion', 'stream', 'research_tools', 'vision'])
    assert.ok(kinds.has(kind), 'Missing ' + kind);
  await pass('OpenAI trace audit', { kinds: [...kinds] });
}
function stop() {
  for (const proc of [child, app])
    if (proc && proc.exitCode === null && proc.signalCode === null)
      proc.kill('SIGTERM');
}
for (const sig of ['SIGINT', 'SIGTERM'])
  process.once(sig, () => {
    stop();
    process.exitCode = 1;
  });
try {
  await save();
  const models = await fetch(OPENAI_BASE_URL + '/models', {
    redirect: 'error',
    headers: { authorization: 'Bearer ' + apiKey },
    signal: AbortSignal.timeout(timeouts().model),
  });
  if (!models.ok)
    throw new Error('OpenAI model inventory HTTP ' + models.status);
  const ids = new Set((await models.json()).data.map((m) => m.id));
  for (const model of new Set([chatModel, vision]))
    assert.ok(ids.has(model), 'OpenAI account does not list ' + model);
  await pass('OpenAI model inventory', { chatModel, vision });
  app = spawn(process.execPath, [server], {
    cwd: root,
    env: {
      ...env,
      PORT: String(port),
      HOSTNAME: '127.0.0.1',
      SEARXNG_API_URL: search,
      OPENAI_BASE_URL,
      OPENAI_API_KEY: apiKey,
      VANE_TRACE: '1',
      VANE_WEB_VISION: '0',
    },
    stdio: 'inherit',
  });
  for (let i = 0; i < 100; i++) {
    assert.equal(app.exitCode, null);
    const res = await requestVane(base + '/api/providers', {
      signal: AbortSignal.timeout(3000),
    }).catch(() => null);
    if (res?.ok) {
      const { providers } = await res.json();
      assert.deepEqual(
        providers.map((p) => p.id),
        [ENV_PROVIDER_ID],
      );
      break;
    }
    if (i === 99) throw new Error('Local production instance unavailable');
    await delay(250);
  }
  await suite('search-smoke');
  await bridge();
  await web(false);
  // These independent requests also test trace isolation. Finish both even
  // if one fails, then fail the run before accepting any incomplete trace.
  const independent = await Promise.allSettled([
    web(true),
    suite('vision-smoke'),
  ]);
  const errors = independent.filter((check) => check.status === 'rejected');
  if (errors.length)
    throw new AggregateError(
      errors.map((check) => check.reason),
      'Live report verification failed',
    );
  await audit();
  summary.status = 'passed';
} finally {
  stop();
  if (summary.status === 'running') summary.status = 'failed';
  summary.finished = new Date().toISOString();
  await save();
}
