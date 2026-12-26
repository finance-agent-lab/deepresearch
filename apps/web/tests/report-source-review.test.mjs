import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { zodResponseFormat } from 'openai/helpers/zod';
import {
  linkedSynthesisSchema,
  synthesisIssues,
  synthesisSchema,
} from '../src/lib/agents/search/reportDesign.ts';
import { intent } from './research-fixtures.mjs';

const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    if (
      s.startsWith('./') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
const { reviewSources } =
  await import('../src/lib/agents/search/reportWriter.ts');
hooks.deregister();

const baseline = 'The trial enrolled patients from three clinics.';
const outcome = 'Recovery times were shorter in the second group.';
const caveat = 'The groups were not randomly assigned.';
const counterTo = 'The trial assigned participants to groups at random.';
const records = [baseline, baseline + ' ' + outcome, caveat].map(
  (content, i) => ({
    content,
    metadata: {
      evidenceType: i ? 'excerpt' : 'snippet',
      url: 'https://example.org/' + i,
    },
  }),
);
const brief = {
  sections: ['Cover', 'Sample', 'Applicability'],
  sectionEvidence: [
    { role: 'format', supporting: [], counter: [] },
    { supporting: [], counter: [] },
    {
      supporting: [{ sourceIndex: 3, quote: caveat }],
      counter: [],
      gap: 'Missing replication',
    },
  ],
  intent: intent({
    chinese: false,
    customOutline: true,
    requestScope: {
      title: null,
      sectionCount: 0,
      headings: [{ text: 'Cover', role: 'format', children: [] }],
      tasks: [],
      challenges: [],
    },
  }),
  design: { question: 'Can the effect be generalized?', method: 'empirical' },
};
const fact = {
  quote: baseline,
  sectionIndex: 2,
  sourceIndex: 2,
  passageIndex: 1,
  role: 'supporting',
  subject: 'Trial',
  metric: 'Sample',
};
const sample = {
  sectionIndex: 2,
  finding: 'Patients were recruited at three clinics.',
  explanation: 'Clinic selection can affect the comparison.',
  challenge: 'Allocation was nonrandom.',
  implication: 'Check baseline health before inferring an effect.',
};
const draft = {
  facts: [
    fact,
    { ...fact, quote: outcome },
    { ...fact, quote: caveat, sourceIndex: 3, role: 'counter', counterTo },
  ],
  forecast: null,
  synthesis: {
    answer: 'Generalizability remains uncertain.',
    tension: 'Faster recovery may reflect selection.',
    chapters: [
      {
        ...sample,
        buildsOn: [],
        contribution: 'Establish the comparison group.',
      },
      {
        sectionIndex: 3,
        buildsOn: [2],
        contribution: 'Identify the external validity limit.',
        finding: 'No independent replication was located.',
        explanation: 'Other populations may differ at baseline.',
        challenge: 'A matched sample might replicate the result.',
        implication: 'Check whether the result holds in another setting.',
      },
    ],
  },
};
const review = (generateObject, plan = brief, sources = records) =>
  reviewSources(
    {
      followUp: plan.design.question,
      chatHistory: [],
      config: { llm: { modelId: 'gpt-4o', generateObject } },
    },
    plan,
    sources,
    true,
  );

test('only the current chapter’s verified selections supply source IDs, including counterevidence', async () => {
  const result = await review(({ schema }) => {
    const json = zodResponseFormat(schema, 'review').json_schema.schema;
    const chapter = json.properties.synthesis.properties.chapters.items;
    assert.equal(chapter.additionalProperties, false);
    assert.ok(!('sourceIndices' in chapter.properties));
    return draft;
  });
  assert.equal(result.facts.length, 3);
  assert.equal(result.facts[2].counterTo, counterTo);
  const synthesis = linkedSynthesisSchema.parse(result.synthesis);
  assert.deepEqual(
    synthesis.chapters.map((c) => c.sourceIndices),
    [[2, 3], []],
  );
  assert.deepEqual(synthesis.chapters[1].buildsOn, [2]);
  const check = () =>
    synthesisIssues(
      synthesis,
      [2, 3],
      (index) => new Set(index === 2 ? [2, 3] : []),
    );
  assert.deepEqual(check(), []);
  synthesis.chapters[1].sourceIndices = [3];
  assert.ok(check().length);
});

test('one observation can support a fact and test distinct propositions', async () => {
  const objection = draft.facts[2];
  const alternative = 'Randomization eliminated allocation bias in this trial.';
  const result = await review(() => ({
    ...draft,
    facts: [
      fact,
      { ...fact, sourceIndex: 3, quote: caveat },
      objection,
      { ...objection, counterTo: alternative },
    ],
  }));
  assert.deepEqual(
    result.facts.map((f) => f.counterTo),
    [undefined, undefined, counterTo, alternative],
  );
  assert.deepEqual(result.synthesis.chapters[0].sourceIndices, [2, 3]);
});

test('repairing a sibling pointer cannot erase or reclassify a located counter', async () => {
  const objection = draft.facts[2];
  const alternative = 'The assignment eliminated selection bias.';
  for (const replacement of [
    [],
    [{ ...objection, role: 'supporting', counterTo: null }],
    [{ ...objection, counterTo: alternative }],
    [objection],
  ]) {
    let attempts = 0;
    const result = await review(({ messages }) => {
      if (++attempts === 1)
        return { ...draft, facts: [{ ...fact, passageIndex: 100 }, objection] };
      assert.match(messages.at(-1).content, /previously located objections/);
      return { ...draft, facts: [fact, ...replacement] };
    });
    assert.equal(attempts, 2);
    assert.deepEqual(
      result.facts.filter((f) => f.role === 'counter').map((f) => f.counterTo),
      replacement[0]?.counterTo === alternative ? [alternative, counterTo] : [counterTo],
    );
    assert.deepEqual(result.synthesis.chapters[0].sourceIndices, [2, 3]);
    assert.deepEqual(result.synthesis.chapters[1].sourceIndices, []);
  }
});

test('a malformed review preserves only independently valid counter rows from a complete decoded object', async () => {
  const objection = draft.facts[2];
  const invalid = {
    ...draft,
    synthesis: null,
    facts: [
      null,
      { ...objection, sectionIndex: 1 },
      { ...objection, sourceIndex: 1, quote: baseline },
      { ...objection, quote: 'invented observation' },
      { ...objection, counterTo: '  ' },
      { ...objection, passageIndex: 2, counterTo: 'Wrong passage.' },
      { ...objection, quote: 'The', counterTo: 'Too short.' },
      objection,
    ],
  };
  for (const providerChecksSchema of [true, false]) {
    let calls = 0;
    const result = await review(({ schema, messages, onInvalidObject }) => {
      if (++calls === 1) {
        if (!providerChecksSchema) return invalid;
        onInvalidObject(invalid);
        return schema.parse(invalid);
      }
      assert.deepEqual(JSON.parse(messages.at(-1).content.split('\n').at(-1)), [objection]);
      assert.ok(!messages.at(-1).content.includes('invented observation'));
      return { ...draft, facts: [fact] };
    });
    assert.equal(calls, 2);
    assert.deepEqual(result.facts.map((f) => f.quote), [baseline, caveat]);
    assert.equal(result.facts[1].counterTo, counterTo);
    assert.deepEqual(result.synthesis.chapters[0].sourceIndices, [2, 3]);
  }
});

test('an oversized rejected draft cannot displace the original evidence or its last objection', async () => {
  let original;
  const result = await review(({ messages }) => {
    if (!original) {
      original = structuredClone(messages);
      return {
        ...draft,
        facts: [
          { ...fact, passageIndex: 100, metric: 'unrelated 123456789 '.repeat(40000) },
          draft.facts[2],
        ],
      };
    }
    assert.equal(messages.length, original.length + 1);
    assert.deepEqual(messages.slice(0, original.length), original);
    assert.ok(messages.at(-1).content.includes(counterTo));
    assert.ok(!messages.at(-1).content.includes('unrelated'));
    return { ...draft, facts: [fact] };
  });
  assert.deepEqual(result.facts.map((f) => f.quote), [baseline, caveat]);
});

test('a correction within the response limit can still carry all earlier independently located objections', async () => {
  const counters = Array.from({ length: 25 }, (_, n) => ({
    ...draft.facts[2], counterTo: 'Cohort ' + (n + 1) + ' was randomly assigned.',
  }));
  let attempts = 0;
  const result = await review(() => ({
    ...draft, facts: ++attempts === 1 ? counters : [fact],
  }));
  assert.equal(attempts, 2);
  assert.deepEqual(result.facts.map((f) => f.counterTo), [undefined, ...counters.map((c) => c.counterTo)]);
});

test('a protocol correction cannot promote a truncated or provisional source to a verified counter', async () => {
  for (const flags of [{ truncated: true }, { publicationStatus: { version: 'draft' } }]) {
    const copies = structuredClone(records);
    Object.assign(copies[2].metadata, flags);
    let calls = 0;
    const result = await review(() =>
      ++calls === 1 ? draft : { ...draft, facts: [fact] }, brief, copies);
    assert.equal(calls, 2);
    assert.deepEqual(result.facts.map((f) => f.quote), [baseline]);
  }
});

test('a retained counter cannot repair an empty or forged response or survive a new source review', async () => {
  const rejected = { ...draft, facts: [...draft.facts, { ...fact, passageIndex: 100 }] };
  for (const facts of [[], [fact, { ...fact, quote: 'trial' }]]) {
    let calls = 0;
    await assert.rejects(review(() =>
      ++calls === 1 ? rejected : { ...draft, facts }), /Report verification failed/);
  }
  const recordsNow = structuredClone(records);
  let calls = 0;
  await assert.rejects(review(() => {
    if (++calls === 1) return rejected;
    recordsNow[2].metadata.url = 'https://example.org/new-version';
    return { ...draft, facts: [fact] };
  }, brief, recordsNow), /Report verification failed/);
  const fresh = await review(() => ({ ...draft, facts: [fact] }), brief, recordsNow);
  assert.deepEqual(fresh.facts.map((f) => f.quote), [baseline]);
  assert.deepEqual(fresh.synthesis.chapters[0].sourceIndices, [2]);
});

test('single-section review retries a false source and never carries that ID into the corrected synthesis', async () => {
  let attempts = 0;
  const result = await review(
    ({ schema }) => {
      assert.doesNotThrow(() => zodResponseFormat(schema, 'review'));
      return {
        facts: [{ ...fact, sourceIndex: ++attempts === 1 ? 3 : 2 }],
        forecast: null,
        synthesis: { ...draft.synthesis, chapters: [sample] },
      };
    },
    { ...brief, sections: brief.sections.slice(0, 2) },
  );
  assert.equal(attempts, 2);
  assert.deepEqual(
    synthesisSchema.parse(result.synthesis).chapters[0].sourceIndices,
    [2],
  );
});

test('empty or forged facts and model-injected chapter sources cannot pass review', async () => {
  for (const facts of [
    [],
    [{ ...fact, sourceIndex: 1 }],
    [{ ...fact, sourceIndex: 3 }],
    [{ ...fact, passageIndex: 2 }],
    [{ ...fact, sectionIndex: 1 }],
    [{ ...fact, quote: 'A completely different observation.' }],
    [fact, { ...draft.facts[2], counterTo: '' }],
    [draft.facts[2], draft.facts[2]],
  ])
    await assert.rejects(
      review(() => ({ ...draft, facts })),
      /Report verification failed/,
    );
  const forged = structuredClone(draft);
  forged.synthesis.chapters[1].sourceIndices = [2];
  await assert.rejects(
    review(() => forged),
    /sourceIndices/,
  );
  await assert.rejects(
    review(assert.fail, brief, [records[0]]),
    /Report verification failed/,
  );
});
