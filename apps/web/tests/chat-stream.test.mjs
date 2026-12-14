import test from 'node:test';
import assert from 'node:assert/strict';
import SessionManager from '../src/lib/session.ts';
import {
  answerText,
  completedHistory,
  readChatStream,
} from '../src/lib/hooks/chatStream.ts';

async function* tokens(...values) {
  for (const contentChunk of values) yield { contentChunk };
}

test('active reconnect gets one latest progress snapshot, never a draft or historical heartbeat', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const session = SessionManager.createSession();
  const live = [];
  const detach = session.subscribeStream((_, data) => live.push(data));
  const observed = [];
  session.subscribe((event, data) => observed.push(data.type || event));
  session.emit('data', { type: 'researchComplete' });
  session.reportProgress({ stage: 'draft', group: 1, total: 2 });
  t.mock.timers.tick(20_000);
  assert.equal(live.at(-1).type, 'heartbeat');
  detach();
  session.reportProgress({
    stage: 'rewrite',
    group: 2,
    total: 2,
    draft: 'private',
  });
  assert.deepEqual(session.getAllBlocks(), []);
  const replay = [];
  session.subscribeStream((event, data) =>
    replay.push(event === 'end' ? { type: 'messageEnd' } : data),
  );
  t.mock.timers.tick(20_000);
  assert.equal(live.length, 3);
  assert.deepEqual(replay, [
    { type: 'researchComplete' },
    { type: 'progress', data: { stage: 'rewrite', group: 2, total: 2 } },
    { type: 'heartbeat' },
  ]);
  session.reportProgress({ stage: 'review', total: 2 });
  await session.streamText(tokens('已审核正文'));
  session.emit('end', {});
  t.mock.timers.tick(40_000);
  assert.equal(replay.at(-1).type, 'messageEnd');
  assert.ok(!observed.includes('heartbeat'));
  const stages = [];
  const blocks = await readChatStream(
    new Response(replay.map((frame) => JSON.stringify(frame)).join('\n')),
    [],
    () => {},
    () => {},
    (p) => stages.push(p.stage),
  );
  assert.deepEqual(stages, ['rewrite', 'review']);
  assert.deepEqual(blocks, session.getAllBlocks());
  assert.equal(answerText(blocks), '已审核正文');
  const final = [];
  session.subscribeStream((event, data) => final.push(data.type || event));
  t.mock.timers.tick(40_000);
  assert.deepEqual(final, ['researchComplete', 'block', 'end']);
});

test('reconnect snapshots contain one current block each and a single terminal event', async () => {
  const session = SessionManager.createSession();
  const live = [];
  session.subscribe((event, data) => {
    live.push(event === 'data' ? data.type : event);
    if (event === 'end') session.removeAllListeners();
  });
  const terminal = [];
  session.subscribe((event) => {
    if (event !== 'data') terminal.push(event);
  });
  session.emitBlock({ id: 's', type: 'source', data: [] });
  session.emit('data', { type: 'researchComplete' });
  const chunks = Array(500).fill('正文内容');
  await session.streamText(tokens(...chunks));
  session.emit('end', {});
  session.emit('error', { data: 'late error' });
  assert.deepEqual(terminal, ['end']);
  assert.ok(live.length < chunks.length);
  const snapshot = [];
  session.subscribe((event, data) =>
    snapshot.push(event === 'data' ? data : { type: event }),
  );
  assert.deepEqual(
    snapshot.map((e) => e.type),
    ['block', 'researchComplete', 'block', 'end'],
  );
  assert.equal(snapshot[2].block.data, chunks.join(''));
});

test('failed streams retain the unsent tail and replay one error without an active subscriber', async () => {
  const session = new SessionManager();
  async function* broken() {
    yield* tokens('开头', '未发出的部分');
    throw new Error('failed');
  }
  await assert.rejects(session.streamText(broken()), /failed/);
  session.emit('error', { data: 'failed' });
  const seen = [];
  session.subscribe((event, data) => seen.push([event, data]));
  assert.equal(seen[0][1].block.data, '开头未发出的部分');
  assert.deepEqual(seen[1], ['error', { data: 'failed' }]);
  await assert.rejects(
    new SessionManager().streamText(tokens('', '   ')),
    /Empty/,
  );
});

test('split UTF-8 and mixed complete/partial NDJSON frames are consumed once, including an unterminated last line', async () => {
  const events = [
    { type: 'researchComplete' },
    { type: 'block', block: { id: 't', type: 'text', data: '中文' } },
    {
      type: 'updateBlock',
      blockId: 't',
      patch: [{ op: 'replace', path: '/data', value: '中文完整' }],
    },
    { type: 'block', block: { id: 'last', type: 'text', data: '尾段' } },
    { type: 'messageEnd' },
  ];
  const bytes = new TextEncoder().encode(
    events.map((e) => JSON.stringify(e)).join('\n'),
  );
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 37));
        for (let i = 37; i < bytes.length; i++)
          controller.enqueue(bytes.slice(i, i + 1));
        controller.close();
      },
    }),
  );
  let completed = 0;
  const states = [];
  const blocks = await readChatStream(
    response,
    [],
    (items) => states.push(items),
    () => completed++,
  );
  assert.equal(completed, 1);
  assert.deepEqual(states.map(answerText), [
    '中文',
    '中文完整',
    '中文完整\n\n尾段',
  ]);
  const msg = { query: '请求', responseBlocks: blocks };
  assert.deepEqual(
    completedHistory(
      ['answering', 'error', 'completed'].map((status) => ({ ...msg, status })),
    ),
    [
      ['human', '请求'],
      ['assistant', '中文完整\n\n尾段'],
    ],
  );
});

test('HTTP errors, absent/invalid frames and empty answers cannot silently succeed', async () => {
  for (const response of [
    new Response(null, { status: 404 }),
    new Response(''),
    new Response('{"type":"researchComplete"}\n{"type"'),
    new Response('{"type":"messageEnd"}'),
    new Response('{"type":"error","data":"失败"}\n'),
  ]) {
    await assert.rejects(
      readChatStream(
        response,
        [],
        () => {},
        () => {},
      ),
    );
  }
});
