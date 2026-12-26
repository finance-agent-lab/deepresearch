import assert from 'node:assert/strict';
import test from 'node:test';
import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { inferenceReviewer } from '../src/lib/agents/search/reportInference.ts';
import { reviewBatches } from '../src/lib/agents/search/reportReviewBatch.ts';
import { researchObject } from '../src/lib/agents/search/researcher/structured.ts';
import { fitsModelContext } from '../src/lib/models/context.ts';

const sources = [
  {
    metadata: { evidenceType: 'excerpt' },
    content: '仅有周六的客流记录，未记录周一至周五的客流。',
  },
];
const draft = '客流每天都上升[1]。周六留有记录[1]。';
const finding = {
  id: 1,
  verdict: 'unsupported',
  basis: '只有单日观测',
  alternative: '工作日可能下降',
  test: '核实其他日期记录',
  evidence: ['1.1'],
};
const observation = {
  id: 2,
  verdict: 'noncausal',
  basis: '报告周六记录',
  alternative: '',
  test: '',
  evidence: ['1.1'],
};

test('a protocol retry cannot downgrade another valid objection to an unchanged sentence', async () => {
  for (const mode of ['schema', 'provider', 'semantic']) {
    let calls = 0;
    const malformed =
      mode === 'semantic' ? { ...observation, evidence: ['3.1'] } : { id: 2 };
    const first = { reviews: [finding, malformed] };
    const inspect = inferenceReviewer(
      {
        modelId: 'gpt-4o',
        generateObject({ messages, onInvalidObject, schema }) {
          if (++calls === 1) {
            if (mode !== 'provider') return first;
            onInvalidObject(first);
            return schema.parse(first);
          }
          assert.equal(messages.at(-2).role, 'assistant');
          assert.deepEqual(
            JSON.parse(messages.at(-2).content).reviews[0],
            finding,
          );
          assert.doesNotMatch(messages.at(-1).content, /工作日可能下降/);
          return { reviews: [{ ...observation, id: 1 }, observation] };
        },
      },
      sources,
      [],
    );
    const result = await inspect(draft);
    assert.equal(calls, 2);
    assert.deepEqual(
      result.findings.map((f) => f.id),
      [1],
    );
    assert.equal(result.reviews[0].verdict, 'unsupported');
    assert.equal(result.reviews[0].test, finding.test);
    assert.equal(result.reviews[1].verdict, 'noncausal');
    assert.equal((await inspect(draft)).findings.length, 1);
    assert.equal(calls, 2);
  }
});

test('foreign or malformed inference objections do not poison a corrected review', async () => {
  for (const bad of [
    { ...finding, evidence: ['9.1'] },
    { ...finding, id: 3 },
    { ...finding, test: '' },
    { ...finding, alternative: undefined },
  ]) {
    let calls = 0;
    const inspect = inferenceReviewer(
      {
        modelId: 'gpt-4o',
        generateObject() {
          return {
            reviews: [
              ++calls === 1 ? bad : { ...observation, id: 1 },
              observation,
            ],
          };
        },
      },
      sources,
      [],
    );
    assert.deepEqual((await inspect(draft)).findings, []);
    assert.equal(calls, 2);
  }
});

test('a second-attempt size limit preserves objections in split children only for this draft', async () => {
  for (const failure of [
    Object.assign(new Error('Stopped'), { finishReason: 'length' }),
    new Error('Report context exhausted'),
  ]) {
    const calls = [];
    const inspect = inferenceReviewer(
      {
        modelId: 'gpt-4o',
        generateObject({ messages }) {
          const { targets } = JSON.parse(messages[1].content);
          calls.push(targets.map((t) => t.id));
          if (calls.length === 1) return { reviews: [finding, { id: 2 }] };
          if (calls.length === 2) throw failure;
          return { reviews: targets.map(({ id }) => ({ ...observation, id })) };
        },
      },
      sources,
      [],
    );
    const first = await inspect(draft);
    assert.deepEqual(calls, [[1, 2], [1, 2], [1], [2]]);
    assert.deepEqual(
      first.findings.map((f) => f.id),
      [1],
    );
    assert.equal(first.reviews[1].verdict, 'noncausal');
    const edited = await inspect(
      draft.replace('客流每天都上升', '只观察了周六的客流'),
    );
    assert.deepEqual(edited.findings, []);
    assert.equal(calls.length, 5);
  }
});

test('a cached acceptance cannot supersede a valid objection from a larger batch', async () => {
  const schema = z.strictObject({
    reviews: z.array(
      z.strictObject({
        id: z.number(),
        verdict: z.enum(['unsupported', 'bounded']),
      }),
    ),
  });
  const calls = [];
  const inspect = reviewBatches(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const ids = JSON.parse(messages[1].content);
        calls.push(ids);
        if (calls.length === 3)
          return { reviews: [{ id: 1, verdict: 'unsupported' }, {}] };
        if (calls.length === 4)
          throw Object.assign(new Error('Stopped'), { finishReason: 'length' });
        return { reviews: ids.map((id) => ({ id, verdict: 'bounded' })) };
      },
    },
    'report.inference',
    schema,
    'Check the scope.',
    () => undefined,
    (_, row) => (row.verdict === 'unsupported' ? row : undefined),
  );
  const run = (limit) =>
    inspect([{ id: 1 }, { id: 2 }], (batch) => batch.map((t) => t.id), limit);
  assert.equal((await run(1)).batches, 2);
  const split = await run(2);
  assert.equal(split.results[0].reviews[0].verdict, 'unsupported');
  assert.equal(split.results[1].reviews[0].verdict, 'bounded');
  assert.deepEqual(calls, [[1], [2], [1, 2], [1, 2], [1]]);
});

const question = [{ role: 'user', content: 'Check the submitted manuscript.' }];
const review = z.strictObject({
  notes: z.array(z.string()),
  blockers: z.array(z.string()),
  edits: z.array(z.strictObject({ line: z.number(), replacement: z.string() })),
});
const clean = { notes: ['Complete'], blockers: [], edits: [] };
const unresolved = '第7行，星期六的观测不足以推断其余日期。';

test('editor retries retain unresolved objections and accept a new ruling or an edit on its own line', async () => {
  const revised = {
    notes: ['Rechecked'],
    blockers: ['第2行，应分别比较两个时段。'],
    edits: [{ line: 4, replacement: '另一些日期没有记录。' }],
  };
  for (const mode of ['provider', 'semantic']) {
    let calls = 0;
    const first = {
      notes: mode === 'provider' ? null : ['Wrong locator'],
      blockers: [
        'Line 2: time windows differ.',
        '第 4 行，未见同期观察。',
        unresolved,
      ],
      edits: [],
    };
    const result = await researchObject(
      {
        modelId: 'gpt-4o',
        generateObject({ onInvalidObject }) {
          if (++calls === 1) {
            if (mode === 'semantic') return first;
            onInvalidObject(first);
            return review.parse(first);
          }
          return revised;
        },
      },
      'report.editor',
      review,
      question,
      (r) => {
        if (calls === 1) return 'Fix the invalid quote location.';
        assert.deepEqual(r.blockers, [...revised.blockers, unresolved]);
      },
    );
    assert.equal(calls, 2);
    assert.deepEqual(result.blockers, [...revised.blockers, unresolved]);
    assert.deepEqual(result.edits, revised.edits);
  }
});

test('one response on a shared line cannot clear the other objections from a protocol retry', async () => {
  const other = 'Line 7: the observation concerns arrivals, not departures.';
  const revision = '第 7 行，需补齐其余日期。';
  for (const [blockers, edits, expected] of [
    [[unresolved], [], [unresolved, other]],
    [[other], [], [other, unresolved]],
    [[revision], [], [revision, unresolved, other]],
    [[], [{ line: 7, replacement: '只能确认星期六的离站记录。' }], [unresolved, other]],
    [[other, unresolved], [], [other, unresolved]],
  ]) {
    let calls = 0;
    const result = await researchObject(
      {
        modelId: 'gpt-4o',
        generateObject() {
          if (++calls === 1) return { ...clean, blockers: [unresolved, other, other] };
          return { ...clean, blockers, edits };
        },
      },
      'report.editor',
      review,
      question,
      () => calls === 1 ? 'Correct an unrelated location.' : undefined,
    );
    assert.equal(calls, 2);
    assert.deepEqual(result.blockers, expected);
    assert.deepEqual(result.edits, edits);
  }
});

test('editor retries account for schema cost, omit a whole oversized draft and keep its objections locally', async () => {
  for (const stage of ['report.editor', 'report.editor.corrections']) {
    const model = 'gpt-4';
    const schema = review.describe('instruction '.repeat(3500));
    const response_format = zodResponseFormat(schema, 'object');
    const first = {
      ...clean,
      notes: ['private '.repeat(3500)],
      blockers: stage === 'report.editor' ? [unresolved] : [],
    };
    const messages = [
      ...question,
      { role: 'assistant', content: JSON.stringify(first) },
    ];
    assert.ok(fitsModelContext({ model, messages }));
    assert.ok(!fitsModelContext({ model, messages, response_format }));
    let calls = 0;
    const result = await researchObject(
      {
        modelId: model,
        generateObject({ messages }) {
          if (++calls === 1) return first;
          assert.equal(messages.length, 2);
          assert.equal(messages[0], question[0]);
          assert.match(messages.at(-1).content, /Invalid position/);
          assert.doesNotMatch(JSON.stringify(messages), /private|星期六/);
          assert.ok(fitsModelContext({ model, messages, response_format }));
          return clean;
        },
      },
      stage,
      schema,
      question,
      () => (calls === 1 ? 'Invalid position.' : undefined),
    );
    assert.equal(calls, 2);
    assert.deepEqual(result.blockers, first.blockers);
  }
});

test('a large locator diagnostic cannot crowd out the original evidence or an outstanding blocker', async () => {
  let calls = 0;
  const result = await researchObject(
    {
      modelId: 'gpt-4',
      generateObject({ messages }) {
        if (++calls === 1) return { ...clean, blockers: [unresolved] };
        assert.equal(messages[0], question[0]);
        assert.equal(messages.length, 2);
        assert.doesNotMatch(messages[1].content, /locator/);
        assert.ok(
          fitsModelContext({
            model: 'gpt-4',
            messages,
            response_format: zodResponseFormat(review, 'object'),
          }),
        );
        return clean;
      },
    },
    'report.editor',
    review,
    question,
    () => (calls === 1 ? 'locator '.repeat(8000) : undefined),
  );
  assert.deepEqual(result.blockers, [unresolved]);
});

test('a syntax error or token stop does not turn a partial draft into a prior objection', async () => {
  for (const error of [
    new SyntaxError('Incomplete review'),
    Object.assign(new Error('Stopped'), { finishReason: 'length' }),
  ]) {
    let calls = 0;
    const result = await researchObject(
      {
        modelId: 'gpt-4o',
        generateObject({ onInvalidObject, messages }) {
          if (++calls === 1) {
            onInvalidObject({ ...clean, blockers: [unresolved] });
            throw error;
          }
          assert.deepEqual(
            messages.map((m) => m.role),
            ['user', 'user'],
          );
          return clean;
        },
      },
      'report.editor',
      review,
      question,
      () => undefined,
    );
    assert.deepEqual(result, clean);
  }
});

test('a malformed batch may be repaired once in smaller groups without losing even the second response’s objection', async () => {
  for (const protocol of ['schema', 'scope']) {
    const calls = [];
    const inspect = inferenceReviewer(
      {
        modelId: 'gpt-4o',
        generateObject({ messages }) {
          const { targets } = JSON.parse(messages[1].content);
          calls.push(targets.map((t) => t.id));
          if (calls.length === 1) return { reviews: [] };
          if (calls.length === 2)
            return {
              reviews: [
                finding,
                protocol === 'schema'
                  ? { id: 2 }
                  : { ...observation, evidence: ['99.9'] },
              ],
            };
          return {
            reviews: targets.map((t) => ({ ...observation, id: t.id })),
          };
        },
      },
      sources,
      [],
    );
    const checked = await inspect(draft);
    assert.deepEqual(calls, [[1, 2], [1, 2], [1], [2]]);
    assert.deepEqual(
      checked.findings.map((f) => f.id),
      [1],
    );
    assert.equal(checked.reviews[0].basis, finding.basis);
  }
});
test('protocol recovery is bounded and does not convert provider failure into a split', async () => {
  for (const network of [false, true]) {
    let calls = 0;
    const inspect = inferenceReviewer(
      {
        modelId: 'gpt-4o',
        generateObject() {
          calls++;
          if (network) throw new Error('Provider unavailable');
          return { reviews: [] };
        },
      },
      sources,
      [],
    );
    await assert.rejects(
      inspect([draft, draft, draft].join('\n')),
      network ? /Provider unavailable/ : /Invalid research plan/,
    );
    assert.equal(calls, network ? 1 : 4);
  }
});
