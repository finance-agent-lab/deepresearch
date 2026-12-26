import {
  reportDigest,
  verifiedReport,
} from '../src/lib/utils/reportIntegrity.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import SessionManager from '../src/lib/session.ts';
import {
  answerText,
  completedHistory,
  readChatStream,
} from '../src/lib/hooks/chatStream.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

const sources = [
  {
    content: 'ignored',
    metadata: { title: '未引用', url: 'https://unused.example/' },
  },
  {
    content: '年报',
    metadata: {
      url: 'file_id://private-key',
      page: 2,
      retrievalMethod: 'original',
      fileName: '/hidden/folder/年报.pdf',
    },
  },
  {
    content: '数据',
    metadata: {
      url: 'https://example.org/file(1)',
      title: '能源[报告]\n<update>',
    },
  },
  { content: '', metadata: { url: 'https://user:secret@example.org/' } },
];
const article = [
  '## 摘要',
  '年报[2]（PDF 第 2 页），另见[4]。`a[1]`',
  '```echart',
  '{"sourceIndices":[3],"series":[{"type":"bar","data":[1,2]}]}',
  '```',
].join('\n');
const review = '# 报告评审记录\n\n## 全文终审\n- 终审通过\n';

test('Markdown preserves raw chart code and original citation indices, without local paths, hidden identifiers or unsafe links', () => {
  const md = reportMarkdown(article, sources);
  assert.ok(md.startsWith(article + '\n\n'));
  assert.match(md, /\[2\]\*\* 年报.pdf · 上传文件 · 摘录页 2/);
  assert.ok(
    md.includes(
      '[3]** [能源\\[报告\\] \\<update\\>](<https://example.org/file(1)>)',
    ),
  );
  assert.match(md, /\[4\]\*\* 来源待核/);
  assert.doesNotMatch(md, /unused|file_id|hidden|secret|未引用|private-key/);
  assert.equal(reportMarkdown('无引用', sources), '无引用');
});

test('review survives replay once, outside message body and follow-up history, only on successful generation', async () => {
  async function* write(broken = false) {
    yield {
      contentChunk: article,
      additionalInfo: {
        reportReview: review,
        reportDigest: reportDigest(article, sources, review),
      },
    };
    if (broken) throw new Error('interrupted');
  }
  const session = SessionManager.createSession();
  session.emitBlock({ id: 'refs', type: 'source', data: sources });
  await session.streamText(write());
  session.emit('end', {});
  const replay = [];
  session.subscribe((event, data) =>
    replay.push(event === 'end' ? { type: 'messageEnd' } : data),
  );
  const blocks = await readChatStream(
    new Response(replay.map((frame) => JSON.stringify(frame)).join('\n')),
    session.getAllBlocks().slice(0, 1),
    () => {},
    () => {},
  );
  assert.deepEqual(
    blocks.map((b) => b.type),
    ['source', 'text', 'reportReview'],
  );
  assert.equal(blocks[2].data, review);
  assert.equal(answerText(blocks), article);
  assert.deepEqual(
    completedHistory([
      { status: 'completed', query: '研究', responseBlocks: blocks },
    ]),
    [['user', '研究']],
  );
  const failed = new SessionManager();
  await assert.rejects(failed.streamText(write(true)), /interrupted/);
  assert.ok(!failed.getAllBlocks().some((b) => b.type === 'reportReview'));
});

// Exercise the actual route, API agent, session and trace. Isolate the model
// registry, research network and writer at their import boundary.
const mocks = {
  '@/lib/models/registry':
    'export default class { async loadChatModel() { return {} } }',
  './research':
    'export async function gatherEvidence(_, input) { return { searchResults: { report: input.config.deepResearch }, widgetOutputs: [] } }',
  './answer': `
    export function prepareAnswer(input, result) {
      async function* answer() {
        if (result.report) {
          input.onReportProgress({stage:'draft', group:1, total:2, draft:'private'});
          input.onReportProgress({stage:'review', total:2});
        }
        yield {
          contentChunk: ${JSON.stringify(article)},
          additionalInfo: result.report ? { reportReview: ${JSON.stringify(review)},reportDigest:${JSON.stringify(reportDigest(article, sources.slice(0, 3), review))} } : {},
        };
        if (input.followUp === 'fail') throw new Error('Report verification failed');
      }
      return { sources: ${JSON.stringify(sources.slice(0, 3))}, answerStream: answer() };
    }
  `,
};
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(mocks, specifier))
      return next(
        'data:text/javascript,' + encodeURIComponent(mocks[specifier]),
        context,
      );
    if (specifier.startsWith('@/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    return next(specifier, context);
  },
});
const { POST } = await import('../src/app/api/search/route.ts');
hooks.deregister();

test('search keeps review metadata separate from the single exported Markdown in JSON, NDJSON and private traces', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vane-exports-'));
  const previous = {
    VANE_TRACE: process.env.VANE_TRACE,
    DATA_DIR: process.env.DATA_DIR,
  };
  process.env.DATA_DIR = dir;
  process.env.VANE_TRACE = '1';
  t.after(async () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const call = (stream, deepResearch = true, query = 'test') =>
    POST(
      new Request('http://localhost/api/search', {
        method: 'POST',
        body: JSON.stringify({
          chatModel: { providerId: 'env-openai', key: 'gpt-6.2-sol' },
          sources: ['web'],
          query,
          deepResearch,
          stream,
        }),
      }),
    );
  const file = (res, name) =>
    join(dir, 'data', 'traces', res.headers.get('x-vane-trace-id'), name);
  const json = await call(false);
  const result = await json.json();
  assert.equal(result.message, article);
  assert.equal(result.reportReview, review);
  assert.equal(result.reportMarkdown, reportMarkdown(article, result.sources));
  assert.equal(
    await readFile(file(json, 'report.md'), 'utf8'),
    result.reportMarkdown,
  );
  assert.doesNotMatch(result.reportMarkdown, /报告评审记录|终审通过/);
  assert.equal((await stat(file(json, 'report.md'))).mode & 0o077, 0);
  const frames = async (res) =>
    (await res.text())
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
  const streamed = await call(true);
  const events = await frames(streamed);
  assert.deepEqual(events.slice(2, 4), [
    { type: 'progress', data: { stage: 'draft', group: 1, total: 2 } },
    { type: 'progress', data: { stage: 'review', total: 2 } },
  ]);
  assert.deepEqual(
    events.map((e) => e.type),
    [
      'init',
      'sources',
      'progress',
      'progress',
      'response',
      'reportMarkdown',
      'reportReview',
      'done',
    ],
  );
  assert.equal(events[4].data, article);
  assert.equal(events[5].data, result.reportMarkdown);
  assert.equal(events[6].data, review);
  assert.deepEqual(
    (await frames(await call(true, false))).map((e) => e.type),
    ['init', 'sources', 'response', 'done'],
  );
  const plain = await call(false, false);
  assert.deepEqual(Object.keys(await plain.json()), ['message', 'sources']);
  const failure = await call(true, true, 'fail');
  const failed = await frames(failure);
  assert.equal(failed.at(-1).type, 'error');
  assert.ok(!failed.some((e) => e.type.startsWith('report')));
  for (const res of [plain, failure])
    await assert.rejects(stat(file(res, 'report.md')), { code: 'ENOENT' });
  for (const res of [json, streamed, plain, failure])
    await assert.rejects(stat(file(res, 'report-review.md')), {
      code: 'ENOENT',
    });
});

test('a bare topic without mode flags uses the report writer and exports the reviewed report', async () => {
  const res = await POST(
    new Request('http://localhost/api/search', {
      method: 'POST',
      body: JSON.stringify({
        chatModel: { providerId: 'env-openai', key: 'gpt-6.2-sol' },
        sources: ['web'],
        query: '城市夜间照明',
      }),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.reportMarkdown.includes(article));
  assert.equal(body.reportReview, review);
});

test('every approved report binds the final review, all source fields and the exact prose in one snapshot', async () => {
  const approved = [
    { id: 's', type: 'source', data: sources },
    { id: 't', type: 'text', data: article },
    {
      id: 'r',
      type: 'reportReview',
      data: review,
      digest: reportDigest(article, sources, review),
    },
  ];
  assert.equal(
    verifiedReport(JSON.parse(JSON.stringify(approved))).text,
    article,
  );
  for (const alter of [
    (b) => b[0].data.reverse(),
    (b) => (b[0].data[1].metadata.fileName = '未审阅的另一份.pdf'),
    (b) => (b[0].data[1].content += '遗漏'),
    (b) => (b[1].data += '尾注'),
    (b) => (b[2].data += '通过'),
    (b) => b.push(b[2]),
    (b) => b.pop(),
  ]) {
    const blocks = structuredClone(approved);
    alter(blocks);
    assert.equal(verifiedReport(blocks), undefined);
  }
  const session = SessionManager.createSession();
  session.emitBlock(approved[0]);
  await assert.rejects(
    session.streamText([
      {
        contentChunk: article,
        additionalInfo: {
          reportBlock: 1,
          reportReview: review,
          reportDigest: 'a'.repeat(64),
        },
      },
    ]),
    /verification failed/,
  );
  assert.ok(!session.getAllBlocks().some((b) => b.type === 'reportReview'));
});
