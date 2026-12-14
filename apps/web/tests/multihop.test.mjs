import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexPassages } from '../src/lib/retrieval/indexFile.ts';

// Exercise the actual SQLite FTS5 search and local BM25 ranking. Only the
// upload inventory and trace sink are replaced, never open the user's files.
const fixture =
  'data:text/javascript,' +
  encodeURIComponent(`
  export const files = new Map(), events = [];
  export default {getFile: id => files.get(id)};
  export function traceEvent(name, data) { events.push({name,data}); }
`);
const { files, events } = await import(fixture);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      (specifier === '../uploads/manager.ts' &&
        context.parentURL?.endsWith('/retrieval/passages.ts')) ||
      (specifier === '../trace.ts' &&
        context.parentURL?.endsWith('/uploads/store.ts'))
    )
      return { url: fixture, shortCircuit: true };
    return next(specifier, context);
  },
});
const { default: Store } = await import('../src/lib/uploads/store.ts');
hooks.deregister();

function library(t, records) {
  files.clear();
  events.length = 0;
  const root = mkdtempSync(join(tmpdir(), 'vane-multihop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [id, chunks] of Object.entries(records)) {
    const contentPath = join(root, id + '.sqlite');
    indexPassages(contentPath, chunks);
    files.set(id, { name: id + '.pdf', id, contentPath });
  }
  return Object.keys(records);
}

function judge(decide) {
  const requests = [];
  return {
    requests,
    async generateObject({ messages, schema }) {
      assert.match(messages[0].content, /^Judge local upload evidence/);
      const request = JSON.parse(messages.at(-1).content);
      requests.push(request);
      return schema.parse({
        decisions: request.candidates
          .map((row) => {
            const [role, anchors = []] = decide(row, request) || ['irrelevant'];
            return {
              index: row.index,
              role,
              quote: role === 'irrelevant' ? '' : row.content.slice(0, 180),
              anchors,
            };
          })
          .reverse(),
      });
    },
  };
}
const doc = (last) => [
  ...Array.from({ length: 8 }, (_, i) => ({
    content: 'Unrelated background ' + i,
  })),
  { page: 9, content: last },
];
const question = '首份设计中的涂层使用什么材料？是否存在异议？';

test('two verified bridge terms connect three files, including a contradictory fourth record', async (t) => {
  const fileIds = library(t, {
    plan: doc('The prototype coating specification is CobaltSeal.'),
    registry: doc('CobaltSeal has batch code TQ-187.'),
    production: doc('Batch TQ-187 uses cellulose as its active coating.'),
    independent: doc('Retest TQ-187 identified starch instead of cellulose.'),
  });
  const llm = judge(({ content }) => {
    if (content.startsWith('The prototype')) return ['bridge', ['CobaltSeal']];
    if (content.startsWith('CobaltSeal')) return ['bridge', ['TQ-187']];
    if (content.startsWith('Batch')) return ['support'];
    if (content.startsWith('Retest')) return ['conflict'];
  });
  const store = new Store({ fileIds, llm, question, mode: 'balanced' });
  const results = await store.query(['prototype'], 10);
  assert.equal(llm.requests.length, 3);
  assert.ok(llm.requests.every((r) => r.question === question));
  assert.ok(
    llm.requests[2].prior.some((p) => p.quote.startsWith('CobaltSeal')),
  );
  const visited = llm.requests.flatMap((r) =>
    r.candidates.map((c) => [c.fileName, c.chunkIndex].join('#')),
  );
  assert.equal(visited.length, new Set(visited).size);
  assert.deepEqual(
    results.map((r) => r.metadata.evidenceRole),
    ['support', 'conflict', 'bridge', 'bridge'],
  );
  const indexed = new Map(results.map(({ metadata: m }) => [m.key, m]));
  assert.equal(indexed.get('production:9').retrievalParent, 'registry:9');
  assert.equal(indexed.get('registry:9').retrievalParent, 'plan:9');
  assert.equal(indexed.get('production:9').retrievalHop, 3);
  assert.ok(
    results.every(
      ({ metadata: m }) =>
        m.page === 9 &&
        m.url === 'file_id://' + m.fileId &&
        m.evidenceType === 'excerpt',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(events),
    /prototype|CobaltSeal|TQ-187|涂层|cellulose/,
  );
  const pair = await store.query(['prototype'], 2);
  assert.deepEqual(
    pair.map((r) => r.metadata.evidenceRole),
    ['support', 'conflict'],
  );
});

test('Chinese image question can select full English rows while deduplicating repeated page fragments only', async (t) => {
  const row =
    '[视觉识别 待核]\nNorth | Q1 | 326.40 | TWh\nSouth | Q1 | 0.40 | TWh';
  const image = { content: row, page: 1, method: 'vision' };
  const fileIds = library(t, {
    figure: [
      image,
      image,
      { ...image, content: '[视觉识别 待核]\nNorth | Q2 | 71.32 | TWh' },
      { content: 'Native text total: 326.40 TWh', page: 1 },
      { ...image, page: 2 },
      { content: 'Background only' },
    ],
    screenshot: [{ content: row, method: 'vision' }],
  });
  const llm = judge(({ content }) =>
    content.includes('TWh') ? ['support'] : undefined,
  );
  const found = await new Store({
    llm,
    fileIds,
    mode: 'speed',
    question: '读取各图电量',
  }).query(['中文问题'], 10);
  assert.equal(found.length, 5);
  assert.equal(found.filter((c) => c.content === row).length, 3);
  assert.equal(found.filter((c) => c.metadata.method === 'vision').length, 4);
  assert.ok(found.some((c) => !c.metadata.page));
  assert.ok(found.some((c) => c.metadata.page === 2));
  assert.ok(found.some((c) => c.content.includes('Q2')));
  assert.ok(
    llm.requests[0].candidates
      .filter((c) => c.method === 'vision')
      .every((c) => c.unverified),
  );
  assert.ok(found.every((c) => c.metadata.retrievalMethod === 'bm25-multihop'));
});

test('empty queries, irrelevant seed records and isolated bridges never become returned evidence', async (t) => {
  const fileIds = library(t, { single: [{ content: 'Internal code Atlas.' }] });
  const llm = judge(() => undefined);
  const store = new Store({ llm, fileIds, mode: 'balanced' });
  assert.deepEqual(await store.query([' ', '!!!', 'and'], 10), []);
  assert.deepEqual(await store.query(['Atlas'], 0), []);
  assert.equal(llm.requests.length, 0);
  assert.deepEqual(await store.query(['无关查询'], 10), []);
  assert.equal(llm.requests.length, 1);
  const bridge = judge(() => ['bridge', ['Atlas']]);
  assert.deepEqual(
    await new Store({ llm: bridge, fileIds, mode: 'quality' }).query(
      ['code'],
      3,
    ),
    [],
  );
  assert.equal(bridge.requests.length, 1);
});

test('chart anchors accept exact parenthesized units without normalizing away evidence differences', async (t) => {
  const fileIds = library(t, {
    chart: [
      {
        content:
          'Electricity demand (TWh) 12.0, 用电增速（%） 3.1, 价格（元/kWh） 0.8',
      },
    ],
  });
  for (const term of [
    'Electricity demand (TWh)',
    '用电增速（%）',
    '价格（元/kWh）',
  ]) {
    const llm = judge(() => ['support', [term]]);
    const hits = await new Store({ fileIds, llm, mode: 'balanced' }).query(
      ['demand'],
      10,
    );
    assert.equal(hits.length, 1);
    assert.equal(llm.requests.length, 1);
  }
  for (const term of [
    'Electricity demand (TWh',
    'Electricity demand (GWh)',
    '用电增速(%)',
    'demand (TWh) 12.0',
  ]) {
    const llm = judge(() => ['support', [term]]);
    await assert.rejects(
      new Store({ fileIds, llm, mode: 'balanced' }).query(['demand'], 10),
      /Invalid upload evidence decision/,
    );
    assert.equal(llm.requests.length, 2);
  }
});

test('invented quotes, hidden anchors, invalid IDs or omitted decisions fail closed and do not expand', async (t) => {
  const content = 'Actual phrase: one endpoint.';
  const fileIds = library(t, { sample: [{ content }] });
  const valid = {
    index: 1,
    quote: 'Actual phrase',
    role: 'support',
    anchors: [],
  };
  for (const decisions of [
    [],
    [valid, valid],
    [{ ...valid, index: 2 }],
    [{ ...valid, quote: 'fake' }],
    [{ ...valid, anchors: ['invented'] }],
    [{ ...valid, anchors: ['endpoint'] }],
    [{ ...valid, role: 'irrelevant' }],
  ]) {
    let calls = 0;
    const llm = {
      async generateObject() {
        calls++;
        return { decisions };
      },
    };
    await assert.rejects(
      new Store({ llm, fileIds, mode: 'quality' }).query(['phrase'], 10),
      /Invalid upload evidence decision/,
    );
    assert.equal(calls, 2);
  }
  let attempts = 0;
  const llm = {
    async generateObject() {
      attempts++;
      throw new Error('provider failure');
    },
  };
  await assert.rejects(
    new Store({ llm, fileIds, mode: 'quality' }).query(['phrase'], 10),
    /provider failure/,
  );
  assert.equal(attempts, 1);
});

test('one checked same-model correction is allowed, hop and question budgets cap further exploration', async (t) => {
  const fileIds = library(t, {
    first: doc('Origin CityA'),
    second: doc('CityA refers to CityB'),
    third: doc('CityB refers to CityC'),
  });
  const llm = judge(({ content }) => {
    if (content.startsWith('Origin')) return ['support', ['CityA']];
    if (content.startsWith('CityA')) return ['support', ['CityB']];
    if (content.startsWith('CityB')) return ['support', ['CityC']];
  });
  const correct = llm.generateObject;
  let calls = 0;
  llm.generateObject = (data) =>
    calls++ === 0 ? { decisions: [] } : correct(data);
  const result = await new Store({
    llm,
    fileIds,
    mode: 'speed',
    question: question.repeat(400),
  }).query(['Origin'], 10);
  assert.equal(calls, 3);
  assert.equal(result.length, 2);
  assert.ok(
    llm.requests.every(
      (r) => r.question.length <= 4096 && r.candidates.length <= 12,
    ),
  );
  assert.equal(result[0].content, 'Origin CityA');
});

test('a late lookup term and its evidence survive the full passage and a crowded prior round', async (t) => {
  const prefix = 'unused appendix '.repeat(100);
  const fileIds = library(t, {
    catalog: [{ content: prefix + 'inventory reference Azurite' }],
    notes: Array.from({ length: 12 }, (_, i) => ({
      content: 'Inventory item ' + i,
    })),
    lookup: doc('Azurite identifies shipment 204.'),
  });
  const llm = judge(({ content }, request) => {
    if (content.startsWith(prefix)) return ['bridge', ['Azurite']];
    if (content.startsWith('Inventory item')) return ['support'];
    if (content.startsWith('Azurite')) {
      assert.ok(request.prior.some((p) => p.quote.includes('Azurite')));
      return ['support'];
    }
  });
  const generate = llm.generateObject;
  llm.generateObject = async (input) => {
    const data = await generate(input);
    for (const item of data.decisions)
      if (item.role === 'bridge') item.quote = 'inventory reference Azurite';
    return data;
  };
  const hits = await new Store({ llm, fileIds, mode: 'balanced' }).query(
    ['inventory'],
    20,
  );
  assert.ok(
    hits.some(
      (c) =>
        c.metadata.retrievalHop === 2 && c.content.includes('shipment 204'),
    ),
  );
  assert.ok(
    hits.some((c) => c.content === prefix + 'inventory reference Azurite'),
  );
});
