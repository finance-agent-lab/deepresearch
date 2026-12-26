import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { zodResponseFormat } from 'openai/helpers/zod';
import { researchObject } from '../src/lib/agents/search/researcher/structured.ts';
import { fitsModelContext } from '../src/lib/models/context.ts';

const schema = z.strictObject({
  coverage: z.array(
    z.strictObject({ sourceIndex: z.number(), quote: z.string() }),
  ),
  tests: z.array(
    z.strictObject({ priority: z.enum(['decisive', 'secondary']) }),
  ),
});
const prompt = [{ role: 'user', content: 'Original record: one observation.' }];
const rejected = {
  coverage: [{ sourceIndex: 1, quote: 'private draft' }],
  tests: [{}],
};
const corrected = {
  coverage: [{ sourceIndex: 1, quote: 'one observation' }],
  tests: [{ priority: 'decisive' }],
};

test('the gap and reassessment retries receive the complete rejected JSON in private and revalidate all rows', async () => {
  for (const stage of ['report.gaps', 'report.reassess']) {
    for (const providerValidation of [true, false]) {
      let calls = 0,
        checks = 0;
      const llm = {
        modelId: 'gpt-4o',
        generateObject({ messages, onInvalidObject }) {
          if (++calls === 1) {
            assert.deepEqual(messages, prompt);
            if (!providerValidation) return rejected;
            onInvalidObject(rejected);
            return schema.parse(rejected);
          }
          assert.equal(messages[0], prompt[0]);
          assert.equal(messages[1].role, 'assistant');
          assert.deepEqual(JSON.parse(messages[1].content), rejected);
          assert.match(messages[2].content, /tests\.0\.priority/);
          assert.doesNotMatch(messages[2].content, /private draft/);
          return corrected;
        },
      };
      const result = await researchObject(llm, stage, schema, prompt, (v) => {
        checks++;
        assert.deepEqual(v, corrected);
      });
      assert.deepEqual(result, corrected);
      assert.equal(calls, 2);
      assert.equal(checks, 1);
    }
  }
});

test('a repaired shape cannot bypass a failed source check', async () => {
  let calls = 0;
  await assert.rejects(
    researchObject(
      {
        modelId: 'gpt-4o',
        generateObject: () =>
          ++calls === 1
            ? rejected
            : { ...corrected, coverage: rejected.coverage },
      },
      'report.gaps',
      schema,
      prompt,
      (v) =>
        prompt[0].content.includes(v.coverage[0].quote)
          ? undefined
          : 'No matching observation.',
    ),
    { stage: 'report.gaps' },
  );
  assert.equal(calls, 2);
});

test('a large schema leaves room for correction but not for a repeated draft, even when the messages alone fit', async () => {
  const large = schema.describe('annotation '.repeat(3600));
  const draft = { ...rejected, omitted: 'draft '.repeat(3500) };
  const model = 'gpt-4';
  const withDraft = [
    ...prompt,
    { role: 'assistant', content: JSON.stringify(draft) },
  ];
  const response_format = zodResponseFormat(large, 'object');
  assert.ok(fitsModelContext({ model, messages: withDraft }));
  assert.ok(!fitsModelContext({ model, messages: withDraft, response_format }));
  let calls = 0;
  const llm = {
    modelId: model,
    generateObject({ messages }) {
      if (++calls === 1) return draft;
      assert.equal(messages.length, 2);
      assert.equal(messages[0], prompt[0]);
      assert.equal(messages[1].role, 'user');
      assert.match(messages[1].content, /tests\.0\.priority/);
      assert.ok(fitsModelContext({ model, messages, response_format }));
      return corrected;
    },
  };
  assert.deepEqual(
    await researchObject(llm, 'report.gaps', large, prompt, () => undefined),
    corrected,
  );
});

test('invalid syntax or a length stop cannot replay a partial gap review', async () => {
  for (const error of [
    new SyntaxError('partial response'),
    Object.assign(new Error('incomplete'), { finishReason: 'length' }),
  ]) {
    let calls = 0;
    const llm = {
      modelId: 'gpt-4o',
      generateObject({ messages, onInvalidObject }) {
        if (++calls === 1) {
          onInvalidObject(rejected);
          throw error;
        }
        assert.deepEqual(
          messages.map((m) => m.role),
          ['user', 'user'],
        );
        assert.doesNotMatch(JSON.stringify(messages), /private draft/);
        return corrected;
      },
    };
    await researchObject(llm, 'report.gaps', schema, prompt, () => undefined);
    assert.equal(calls, 2);
  }
});

test('repeated enum confusion narrows the response to ordered labels and rechecks the whole record', async () => {
  const review = z.strictObject({
    coverage: schema.shape.coverage,
    tests: z.array(
      z.strictObject({
        rival: z.enum(['supported', 'weakened', 'untested']),
        priority: z.enum(['decisive', 'secondary']),
        impact: z.string(),
      }),
    ),
  });
  const original = {
    coverage: corrected.coverage,
    tests: [
      {
        rival: '共同季节变化足以解释入馆人数增加',
        priority: '重要',
        impact: '同一季节对照未见增加。',
      },
    ],
  };
  const valid = [
    { slot: 1, value: 'weakened' },
    { slot: 2, value: 'decisive' },
  ];
  for (const state of [
    'ok',
    'provider',
    'wrong order',
    'wrong field',
    'missing',
    'rewrite',
    'bad source',
    'failure',
  ]) {
    let attempts = 0,
      checks = 0;
    const llm = {
      modelId: 'gpt-4o',
      generateObject({ schema, messages, onInvalidObject }) {
        if (++attempts < 3) {
          if (state !== 'provider') return original;
          onInvalidObject(original);
          return schema.parse(original);
        }
        assert.deepEqual(messages[0], prompt[0]);
        assert.ok(schema.shape.selections);
        const { slots, draft } = JSON.parse(
          messages.at(-1).content.split('\n').at(-1),
        );
        assert.deepEqual(
          slots.map((s) => s.field),
          ['rival', 'priority'],
        );
        assert.deepEqual(draft.tests, [
          { rival: null, priority: null, impact: original.tests[0].impact },
        ]);
        if (state === 'failure') throw new Error('Provider unavailable');
        if (state === 'wrong order') return { selections: valid.toReversed() };
        if (state === 'wrong field')
          return { selections: [{ slot: 1, value: 'secondary' }, valid[1]] };
        if (state === 'missing') return { selections: [valid[0]] };
        if (state === 'rewrite') return { selections: valid, coverage: [] };
        return { selections: valid };
      },
    };
    const job = researchObject(llm, 'report.gaps', review, prompt, (r) => {
      checks++;
      assert.deepEqual(r.coverage, corrected.coverage);
      assert.deepEqual(r.tests, [
        {
          rival: 'weakened',
          priority: 'decisive',
          impact: original.tests[0].impact,
        },
      ]);
      if (state === 'bad source') return 'Contrast not found in original';
    });
    if (['ok', 'provider'].includes(state))
      assert.equal((await job).tests[0].rival, 'weakened');
    else
      await assert.rejects(
        job,
        state === 'failure' ? /Provider unavailable/ : { stage: 'report.gaps' },
      );
    assert.equal(attempts, 3);
    assert.equal(
      checks,
      ['ok', 'provider', 'bad source'].includes(state) ? 1 : 0,
    );
    assert.equal(original.tests[0].priority, '重要');
  }
});
test('a missing record, a mixed schema failure or an excessive draft cannot become a label-only review', async () => {
  for (const raw of [
    { ...corrected, tests: [{}] },
    { coverage: [], tests: [{ priority: 'urgent', unexpected: true }] },
    {
      coverage: [{ sourceIndex: 1, quote: 'record '.repeat(15000) }],
      tests: [{ priority: 'urgent' }],
    },
  ]) {
    let calls = 0;
    await assert.rejects(
      researchObject(
        {
          modelId: 'gpt-4',
          generateObject() {
            calls++;
            return raw;
          },
        },
        'report.reassess',
        schema,
        prompt,
        () => undefined,
      ),
      { stage: 'report.reassess' },
    );
    assert.equal(calls, 2);
  }
});
