import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { z } from 'zod';
import { reviewBatches } from '../src/lib/agents/search/reportReviewBatch.ts';
import { traceEvent, withUploadTrace } from '../src/lib/trace.ts';

function reviewer(generate) {
  const inspect = reviewBatches(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        return generate(JSON.parse(messages[1].content), messages.length > 2);
      },
    },
    'report.inference',
    z.strictObject({ ids: z.array(z.number()) }),
    'Review each target.',
    (batch, r) =>
      JSON.stringify(batch.map((t) => t.id)) === JSON.stringify(r.ids)
        ? undefined
        : 'Incorrect order.',
  );
  return (n, limit, content = (batch) => batch.map((t) => t.id)) =>
    inspect(
      Array.from({ length: n }, (_, i) => ({ id: i + 1 })),
      content,
      limit,
    );
}

const scoped = (batch, local) => ({
  ids: batch.map(({ id }) => id),
  context: local ? 'neighbors' : 'manuscript',
});
const providerLimit = () =>
  Object.assign(new Error('Provider capacity'), { code: 'context_length_exceeded' });

test('a provider-only limit retries even one whole target with its local context and reuses only that input', async () => {
  const calls = [];
  const run = reviewer(({ ids, context }) => {
    calls.push([ids, context]);
    if (context === 'manuscript') throw providerLimit();
    return { ids };
  });
  const first = await run(1, 8, scoped);
  assert.deepEqual(first.results, [{ ids: [1] }]);
  assert.equal((await run(1, 8, scoped)).batches, 0);
  const changed = (batch, local) => local
    ? { ...scoped(batch, local), context: 'revised neighbors' }
    : scoped(batch, local);
  assert.equal((await run(1, 8, changed)).batches, 1);
  assert.deepEqual(calls, [
    [[1], 'manuscript'],
    [[1], 'neighbors'],
    [[1], 'revised neighbors'],
  ]);
});

test('the line map for a short manuscript need not be smaller than the whole text', async () => {
  const calls = [];
  const run = reviewer(({ ids, context }) => {
    calls.push([context, ids]);
    if (ids.length > 1) throw providerLimit();
    return { ids };
  });
  const inspect = (batch, local) => ({
    ids: batch.map((t) => t.id),
    context: local ? 'longer line metadata '.repeat(40) : 'short',
  });
  const result = await run(2, 8, inspect);
  assert.deepEqual(result.results.flatMap((r) => r.ids), [1, 2]);
  assert.equal((await run(2, 8, inspect)).batches, 0);
  assert.deepEqual(calls, [['short', [1, 2]], ['short', [1]], ['short', [2]]]);
});

test('local splits keep the odd final target, never resending a rejected envelope', async () => {
  const calls = [];
  const run = reviewer(({ ids, context }) => {
    calls.push([context, ids]);
    if (ids.length > 2) throw providerLimit();
    return { ids };
  });
  const result = await run(5, 8, scoped);
  assert.deepEqual(result.results.flatMap((r) => r.ids), [1, 2, 3, 4, 5]);
  assert.equal((await run(5, 8, scoped)).batches, 0);
  assert.deepEqual(calls, [
    ['manuscript', [1, 2, 3, 4, 5]],
    ['neighbors', [1, 2, 3, 4, 5]],
    ['neighbors', [1, 2, 3]],
    ['neighbors', [1, 2]],
    ['neighbors', [3]],
    ['neighbors', [4, 5]],
  ]);
});

test('an exhausted singleton surfaces the last capacity error without retrying identical payloads', async () => {
  for (const content of [undefined, scoped]) {
    const rejected = [];
    const run = reviewer(() => {
      const error = rejected.length ? new Error('Report context exhausted') : providerLimit();
      rejected.push(error);
      throw error;
    });
    await assert.rejects(run(1, 5, content), (e) => e === rejected.at(-1));
    assert.equal(rejected.length, content ? 2 : 1);
  }
});

test('an objection survives a retry capacity error, a cached local pass and a further split', async () => {
  const calls = [];
  const inspect = reviewBatches(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const { context, ids } = JSON.parse(messages[1].content);
        calls.push([context, ids]);
        if (context === 'manuscript') {
          if (messages.length > 2) throw providerLimit();
          // The first entry is missing. The last entry is independently valid.
          return { reviews: [{ id: 2, verdict: 'unsupported' }] };
        }
        if (calls.length > 1 && ids.length > 1) throw providerLimit();
        return { reviews: ids.map((id) => ({ id, verdict: 'bounded' })) };
      },
    },
    'report.inference',
    z.strictObject({ reviews: z.array(z.strictObject({
      id: z.number(), verdict: z.enum(['bounded', 'unsupported']),
    })) }),
    'Check all targets.',
    (batch, { reviews }) =>
      reviews.length === batch.length && reviews.every((r, i) => r.id === batch[i].id)
        ? undefined
        : 'Return every id in order.',
    (batch, row) =>
      row.verdict === 'unsupported' && batch.some((t) => t.id === row.id) ? row : undefined,
  );
  const targets = [{ id: 1 }, { id: 2 }];
  const local = (batch) => scoped(batch, true);
  assert.equal((await inspect(targets, local, 4)).batches, 1);
  const result = await inspect(targets, scoped, 4);
  assert.deepEqual(result.results.flatMap((r) => r.reviews), [
    { id: 1, verdict: 'bounded' },
    { id: 2, verdict: 'unsupported' },
  ]);
  assert.deepEqual(calls, [
    ['neighbors', [1, 2]],
    ['manuscript', [1, 2]],
    ['manuscript', [1, 2]],
    ['neighbors', [1, 2]],
    ['neighbors', [1]],
    ['neighbors', [2]],
  ]);
  assert.equal((await inspect(targets, local, 4)).batches, 0);
});

async function recorded(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'vane-batches-'));
  const { DATA_DIR, VANE_TRACE } = process.env;
  try {
    process.env.DATA_DIR = dir;
    process.env.VANE_TRACE = '1';
    const response = await withUploadTrace(async () => {
      traceEvent('batch-test', {});
      await fn();
      return new Response();
    });
    const path = join(
      dir,
      'data',
      'traces',
      response.headers.get('X-Vane-Trace-Id'),
      'events.jsonl',
    );
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((e) => e.name === 'report.review.batch')
      .map((e) => e.data);
  } finally {
    if (DATA_DIR === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = DATA_DIR;
    if (VANE_TRACE === undefined) delete process.env.VANE_TRACE;
    else process.env.VANE_TRACE = VANE_TRACE;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('completed batches trace only counts of source context actually carried to the reader', async () => {
  const logs = await recorded(async () => {
    const run = reviewer(({ ids }) => ({ ids }));
    const payload = (batch) => ({
      ids: batch.map((t) => t.id),
      passageLinks: {
        '1.1': { before: ['ctx-3.1'], after: [], missing: [] },
        '2.1': { before: ['ctx-3.1'], after: [], missing: ['after'] },
      },
      adjacentText: { 'ctx-3.1': 'sensitive heading' },
    });
    await run(2, 2, payload);
    await run(2, 2, payload);
  });
  assert.deepEqual(logs.map((e) => e.cached), [false, true]);
  for (const e of logs) {
    assert.deepEqual(e.sourceContext, { passages: 2, neighbors: 1, open: 1 });
    assert.doesNotMatch(JSON.stringify(e), /sensitive heading/);
  }
});

test('two roots may finish out of order but their split children stay bounded and replay in manuscript order', async () => {
  let live = 0,
    peak = 0;
  const done = [];
  const run = reviewer(async (ids) => {
    peak = Math.max(peak, ++live);
    try {
      await tick();
      if (ids[0] === 1) await tick();
      if (ids.length > 1)
        throw Object.assign(new Error('Limit'), { finishReason: 'length' });
      done.push(ids[0]);
      return { ids };
    } finally {
      live--;
    }
  });
  const events = await recorded(async () => {
    const result = await run(9, 4);
    assert.equal(result.batches, 9);
    assert.deepEqual(
      result.results.flatMap((row) => row.ids),
      [1, 2, 3, 4, 5, 6, 7, 8, 9],
    );
  });
  assert.equal(peak, 2);
  assert.equal(done[0], 5);
  assert.equal(done.at(-1), 9);
  assert.deepEqual(
    events.map((e) => e.first),
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.ok(events.every((e) => e.count === 1 && !e.cached));
  assert.equal((await run(9, 1)).batches, 0);
});

test('a failed pair drains, starts no later pair and commits neither earlier nor sibling successes', async () => {
  const failed = new Error('Provider failed');
  let fail = true,
    drained = false;
  const calls = [];
  const run = reviewer(async (ids) => {
    const [id] = ids;
    calls.push(id);
    if (fail && id === 3) throw failed;
    if (id === 4) {
      await tick();
      drained = true;
    }
    return { ids };
  });
  const events = await recorded(async () => {
    await assert.rejects(run(5, 1), (e) => e === failed);
    assert.ok(drained);
    assert.deepEqual(calls, [1, 2, 3, 4]);
    assert.equal((await run(0, 1)).batches, 0);
  });
  assert.deepEqual(events, []);
  fail = false;
  assert.equal((await run(5, 1)).batches, 5);
  assert.deepEqual(calls, [1, 2, 3, 4, 1, 2, 3, 4, 5]);
});
