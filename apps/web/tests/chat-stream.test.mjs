import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import SessionManager from '../src/lib/session.ts';
import {
  answerDuration,
  answerText,
  completedHistory,
  completedTurnHistory,
  readChatStream,
} from '../src/lib/hooks/chatStream.ts';

async function* tokens(...values) {
  for (const contentChunk of values) yield { contentChunk };
}

test('active reconnect gets one latest progress snapshot, never a draft or historical heartbeat', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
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
    {
      type: 'progress',
      data: { stage: 'rewrite', group: 2, total: 2 },
      elapsedMs: 20_000,
    },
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

test('timeline appends once, preserving server timings across streaming, storage and reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const session = new SessionManager();
  const frames = [];
  session.subscribe((event, data) => {
    frames.push(
      JSON.stringify(event === 'end' ? { type: 'messageEnd' } : data),
    );
  });
  session.emitBlock({ id: 'r', type: 'research', data: { subSteps: [] } });
  t.mock.timers.tick(120);
  session.recordResearchStep('r', {
    id: 's',
    type: 'searching',
    searching: ['q'],
  });
  t.mock.timers.tick(800);
  session.recordResearchStep('r', {
    id: 'f',
    type: 'search_results',
    reading: [],
  });
  session.emit('data', { type: 'researchComplete' });
  t.mock.timers.tick(3_500);
  await session.streamText(tokens('正文'));
  session.emit('end', {});

  const snapshots = [];
  const live = await readChatStream(
    new Response(frames.join('\n')),
    [],
    (blocks) => snapshots.push(blocks),
    () => {},
  );
  assert.equal(snapshots[0][0].data.subSteps.length, 0);
  assert.equal(snapshots[1][0].data.subSteps.length, 1);
  assert.deepEqual(
    live[0].data.subSteps.map((step) => step.elapsedMs),
    [120, 920],
  );
  assert.equal(answerDuration(live), 4_420);
  assert.equal(
    answerDuration([{ id: 'old', type: 'text', data: '旧回答' }]),
    undefined,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(session.getAllBlocks())), live);
  const replay = [];
  session.subscribe((_, event) => {
    if (event.type === 'block') replay.push(event.block);
  });
  assert.deepEqual(replay, live);
});

test('report timeline retains ordered stages and groups without duplicates, private fields or mutation', async () => {
  const updates = [
    { stage: 'draft', group: 1, total: 2, draft: 'private' },
    { stage: 'draft', group: 1, total: 2 },
    { stage: 'rewrite', group: 1, total: 2 },
    { stage: 'draft', group: 2, total: 2 },
    { stage: 'review', total: 2 },
  ];
  const frames = [
    ...updates.map((data, elapsedMs) => ({
      type: 'progress',
      data,
      elapsedMs,
    })),
    { type: 'block', block: { id: 'a', type: 'text', data: '完成' } },
    { type: 'messageEnd' },
  ];
  const history = [];
  const blocks = await readChatStream(
    new Response(frames.map((frame) => JSON.stringify(frame)).join('\n')),
    [],
    () => {},
    () => {},
    (step, steps) => {
      assert.equal(step, steps.at(-1));
      history.push(steps);
    },
  );
  assert.deepEqual(
    history.map((steps) => steps.length),
    [1, 2, 3, 4],
  );
  assert.deepEqual(history.at(-1), [
    { stage: 'draft', group: 1, total: 2, elapsedMs: 0 },
    { stage: 'rewrite', group: 1, total: 2, elapsedMs: 2 },
    { stage: 'draft', group: 2, total: 2, elapsedMs: 3 },
    { stage: 'review', total: 2, elapsedMs: 4 },
  ]);
  assert.deepEqual(blocks, [{ id: 'a', type: 'text', data: '完成' }]);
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

test('live follow-ups, restored chats and retries keep the question but exclude answers based on uploads', async () => {
  const web = {
    metadata: { url: 'https://example.org/' },
    content: '公开来源',
  };
  const question = '仅看附件，比较两个方案';
  const answer = '第一段含内部报价。\n\n第二段仍然是内部数据。';
  const previous = {
    status: 'completed',
    query: '介绍方案',
    responseBlocks: [
      { id: 's', type: 'source', data: [web] },
      { id: 't', type: 'text', data: '公开回答[1]。' },
    ],
  };
  const later = {
    ...previous,
    query: '新话题，公开资料怎么样？',
  };
  for (const metadata of [
    { fileId: 'private' },
    { url: 'file_id://private' },
    { url: 'File' },
  ]) {
    const frames = [
      { id: 's', type: 'source', data: [web, { metadata, content: '原件' }] },
      { id: 'a', type: 'text', data: '第一段含内部报价。' },
      { id: 'b', type: 'text', data: '第二段仍然是内部数据。' },
    ].map((block) => JSON.stringify({ type: 'block', block }));
    frames.push(JSON.stringify({ type: 'messageEnd' }));
    const blocks = await readChatStream(
      new Response(frames.join('\n')),
      [],
      () => {},
      () => {},
    );
    const turn = completedTurnHistory(question, blocks);
    assert.deepEqual(turn, [['human', question]]);
    assert.equal(answerText(blocks), answer);
    const messages = [
      previous,
      { status: 'completed', query: question, responseBlocks: blocks },
      later,
    ];
    const prefix = [
      ['human', previous.query],
      ['assistant', '公开回答[1]。'],
      ...turn,
    ];
    assert.deepEqual(completedHistory(messages.slice(0, 2)), prefix);
    assert.deepEqual(completedHistory(messages), [
      ...prefix,
      ['human', later.query],
      ['assistant', '公开回答[1]。'],
    ]);
  }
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

test('a browser disconnect reattaches to the same report once without repeating its research, progress or text', async (t) => {
  const hooks = registerHooks({
    resolve(s, c, next) {
      return next(
        s === '@/lib/session'
          ? new URL('../src/lib/session.ts', import.meta.url).href
          : s,
        c,
      );
    },
  });
  const { POST } = await import('../src/app/api/reconnect/[id]/route.ts');
  hooks.deregister();
  const session = SessionManager.createSession();
  session.emitBlock({ id: 's', type: 'source', data: [] });
  session.emit('data', { type: 'researchComplete' });
  session.reportProgress({ stage: 'review', total: 4 });
  const body = '## 总结\n' + '中文证据与分析。'.repeat(8000) + '\n尾段。';
  const replay = () =>
    POST(new Request('http://localhost/'), {
      params: Promise.resolve({ id: session.id }),
    });
  const initial = await replay();
  assert.equal(initial.headers.get('x-vane-session-id'), session.id);
  const controller = new AbortController();
  const requests = t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.equal(path, '/api/reconnect/' + session.id);
    assert.deepEqual(init, { method: 'POST', signal: controller.signal });
    const response = await replay();
    await session.streamText(tokens(body));
    session.emit('end', {});
    return response;
  });
  let research = 0;
  const stages = [];
  const reader = initial.body.getReader();
  const broken = new ReadableStream({
    async start(stream) {
      for (let i = 0; i < 3; i++) stream.enqueue((await reader.read()).value);
      await reader.cancel();
      stream.enqueue(
        new TextEncoder().encode('{"type":"block","block":{"data":"半截'),
      );
      stream.close();
    },
  });
  const blocks = await readChatStream(
    new Response(broken, { headers: initial.headers }),
    [],
    () => {},
    () => research++,
    (step) => stages.push(step.stage),
    controller.signal,
  );
  assert.equal(requests.mock.callCount(), 1);
  assert.equal(research, 1);
  assert.deepEqual(stages, ['review']);
  assert.deepEqual(blocks, session.getAllBlocks());
  assert.equal(answerText(blocks), body);
});

test('browser recovery is bounded and never resubmits failed or cancelled research', async (t) => {
  const headers = { 'X-Vane-Session-Id': crypto.randomUUID() };
  const read = (body, signal = new AbortController().signal) =>
    readChatStream(
      new Response(body, { headers }),
      [],
      () => {},
      () => {},
      undefined,
      signal,
    );
  const requests = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('', { headers }),
  );
  await assert.rejects(read('{"type":"error","data":"终审失败"}'), /终审失败/);
  await assert.rejects(read('', AbortSignal.abort()));
  await assert.rejects(read('{"type":"messageEnd"}'), /未收到回答正文/);
  assert.equal(requests.mock.callCount(), 0);
  await assert.rejects(
    read(
      new ReadableStream({
        start(stream) {
          stream.error(new TypeError('terminated'));
        },
      }),
    ),
    /回答传输中断/,
  );
  assert.equal(requests.mock.callCount(), 1);
  await assert.rejects(read(''), /回答传输中断/);
  assert.equal(requests.mock.callCount(), 2);
});
