import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { messages } from '../src/lib/db/schema.ts';
import SessionManager from '../src/lib/session.ts';

// Import the agent once. Each HTTP attempt creates a new agent and backend
// session, while the real session registry and reportRetry module stay live.
const doubles =
  'data:text/javascript,' +
  encodeURIComponent(`
    export let db, gatherEvidence, prepareAnswer, currentTraceId, traceEvent;
    export { db as default };
    export function bind(values) {
      ({ db, gatherEvidence, prepareAnswer, currentTraceId, traceEvent } = values);
    }
  `);
const { bind } = await import(doubles);
const hooks = registerHooks({
  resolve(s, c, next) {
    if (c.parentURL?.endsWith('/agents/search/index.ts')) {
      if (['@/lib/db', '@/lib/trace', './research', './answer'].includes(s))
        return next(doubles, c);
      if (s.startsWith('@/'))
        return next(
          new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
          c,
        );
    }
    return next(s, c);
  },
});
const { default: SearchAgent } =
  await import('../src/lib/agents/search/index.ts');
hooks.deregister();

function conversation(t) {
  const db = drizzle(':memory:', { schema: { messages } });
  t.after(() => db.$client.close());
  db.$client.exec(`CREATE TABLE messages (
    id INTEGER PRIMARY KEY, messageId TEXT, chatId TEXT, backendId TEXT,
    query TEXT, optimizationMode TEXT, createdAt TEXT, errorMessage TEXT,
    responseBlocks TEXT, status TEXT
  )`);
  let searches = 0;
  return async function attempt({
    fail = false,
    publish = false,
    change = {},
  } = {}) {
    const session = SessionManager.createSession();
    const live = [];
    session.subscribe((event, data) =>
      live.push([event, structuredClone(data)]),
    );
    const trace = crypto.randomUUID();
    const events = [];
    let incoming;
    bind({
      db,
      currentTraceId: () => trace,
      traceEvent: (name, data) =>
        events.push({ name, ...structuredClone(data) }),
      async gatherEvidence(session) {
        searches++;
        session.emitBlock({
          id: 'study',
          type: 'research',
          data: { subSteps: [] },
        });
        session.recordResearchStep('study', {
          id: 'search',
          type: 'searching',
          searching: ['行业产量 ' + searches],
        });
        return {
          widgetOutputs: [],
          searchResults: {
            findings: [],
            searchFindings: [
              {
                content: '原始资料 ' + searches,
                metadata: {
                  evidenceType: 'excerpt',
                  url: 'https://example.org/' + searches,
                },
              },
            ],
            report: { sections: ['产量', '销量'], limitations: [] },
          },
        };
      },
      prepareAnswer({ draftState }, results) {
        incoming = structuredClone(draftState.groups);
        async function* write() {
          if (fail) {
            draftState.groups.push('私有草稿 ' + (incoming.length + 1));
            if (publish) yield { contentChunk: '已公开的第一句' };
            throw Object.assign(new Error('timed out'), {
              name: 'APIConnectionTimeoutError',
            });
          }
          yield { contentChunk: '复核完成的正文' };
        }
        return { sources: results.searchFindings, answerStream: write() };
      },
    });
    const run = new SearchAgent().searchAsync(session, {
      chatId: 'chat',
      messageId: 'message',
      followUp: '比较产销量',
      chatHistory: [{ role: 'user', content: '只研究国内市场' }],
      config: {
        llm: {},
        mode: 'quality',
        deepResearch: true,
        modelKey: 'provider/model',
        sources: ['web'],
        fileIds: [],
        systemInstructions: '',
      },
      ...change,
    });
    if (fail) {
      await assert.rejects(run, { name: 'APIConnectionTimeoutError' });
      // The chat route records the failure after searchAsync rethrows it.
      db.update(messages)
        .set({ status: 'error', responseBlocks: session.getAllBlocks() })
        .where(eq(messages.backendId, session.id))
        .run();
      session.emit('error', { data: 'timed out' });
    } else await run;

    const saved = db.select().from(messages).all();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].backendId, session.id);
    assert.equal(saved[0].status, fail ? 'error' : 'completed');
    assert.deepEqual(saved[0].responseBlocks, session.getAllBlocks());
    assert.doesNotMatch(JSON.stringify([saved, events, live]), /私有草稿/);
    assert.doesNotMatch(
      JSON.stringify([saved, live]),
      /evidenceTraceId|evidenceSessionId/,
    );
    return { session, trace, events, incoming, searches };
  };
}

for (const [failures, label] of [
  [1, 'one interruption'],
  [2, 'two consecutive interruptions'],
]) {
  test('the original evidence survives ' + label, async (t) => {
    const attempt = conversation(t);
    const first = await attempt({ fail: true });
    const origin = {
      evidenceTraceId: first.trace,
      evidenceSessionId: first.session.id,
    };
    assert.deepEqual(first.events, [
      { name: 'report.interrupted', ...origin, groups: 1 },
    ]);
    let previous = first;
    for (let i = 1; i <= failures; i++) {
      const fail = i < failures;
      const next = await attempt({ fail });
      assert.equal(next.searches, 1);
      assert.deepEqual(next.incoming, ['私有草稿 1', '私有草稿 2'].slice(0, i));
      assert.deepEqual(next.events, [
        {
          name: 'report.resume',
          previousSession: previous.session.id,
          ...origin,
          groups: i,
          queries: ['行业产量 1'],
          sources: 1,
          report: { sections: ['产量', '销量'], limitations: [] },
        },
        ...(fail
          ? [{ name: 'report.interrupted', ...origin, groups: i + 1 }]
          : []),
      ]);
      const [study, source] = next.session.getAllBlocks();
      assert.deepEqual(study, first.session.getBlock('study'));
      assert.notEqual(study, first.session.getBlock('study'));
      assert.equal(source.data[0].content, '原始资料 1');
      previous = next;
    }
    const replay = [];
    previous.session.subscribe((event, data) =>
      replay.push(data.block?.type ?? data.type ?? event),
    );
    assert.deepEqual(replay, [
      'research',
      'source',
      'researchComplete',
      'text',
      'end',
    ]);
  });
}

for (const [reason, change, publish] of [
  ['the request changed', { followUp: '改查海外市场' }, false],
  ['the conversation changed', { chatHistory: [] }, false],
  ['text was already public', {}, true],
]) {
  test('a retry performs new research when ' + reason, async (t) => {
    const attempt = conversation(t);
    const first = await attempt({ fail: true, publish });
    assert.equal(
      first.session.getAllBlocks().some((b) => b.type === 'text'),
      publish,
    );
    assert.equal(first.events.length, publish ? 0 : 1);
    const next = await attempt({ change });
    assert.equal(next.searches, 2);
    assert.deepEqual(next.incoming, []);
    assert.deepEqual(next.events, []);
    assert.equal(next.session.getAllBlocks()[1].data[0].content, '原始资料 2');
  });
}
