import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferenceScope } from '../src/lib/agents/search/reportInferenceScope.ts';
import { logicReviewer } from '../src/lib/agents/search/reportLogic.ts';
import { manuscriptContext } from '../src/lib/agents/search/reportInference.ts';
import {
  blindPairs,
  follows,
  judgmentIssue,
  logicEvidenceId,
  logicIssues,
  manuscriptId,
  readingIssue,
  verifyLogic,
} from '../src/lib/agents/search/reportLogicScope.ts';
import { fitsModelContext } from '../src/lib/models/context.ts';
import { zodResponseFormat } from 'openai/helpers/zod';
const record = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const sources = [record('古城北门在修复后开放。'), record('南门当年仍关闭。')];
const report =
  '## 古城开放情况\n\n北门开放推翻了“所有城门均开放”[1]；南门关闭是全体开放的反例[2]。';
const scope = {
  question: '评估不同城门的开放情况。',
  sections: [],
  analysis: '',
};
const statement = ({ id }) => ({ id, kind: 'statement', links: [] });
const arg = (id, premise, force = 'refutes') => ({
  id,
  kind: 'argument',
  links: [{ premise, proposition: '所有城门均开放', force, changeFrom: null }],
});
const judgment = (id, direction, evidence = []) => ({
  id,
  direction,
  evidence,
  necessary: false,
  basis: '按同一时点的城门状态判断。',
});
const rows = [statement({ id: 1 }), arg(2, '北门开放'), arg(3, '南门关闭')];
const contrary = (id) => ({
  id,
  together: false,
  premiseAlone: true,
  propositionAlone: true,
  basis: '一扇门关闭时不可能全部开放。',
});
const possible = (id) => ({
  id, together: true, premiseAlone: true, propositionAlone: id !== 1,
  basis: '北门开放时南门仍可能开放或关闭。',
});
const checks = [
  judgment(1, 'favors', ['1.1']),
  judgment(2, 'excludes', ['2.1']),
];

test('an accurate qualification cannot absorb a backwards claim in a sibling branch or borrow its citation', async () => {
  const seen = [];
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ messages, schema }) {
        const request = JSON.parse(messages[1].content);
        if (schema.shape.possibilities) {
          assert.deepEqual(request, {
            id: 2,
            premise: '南门关闭',
            proposition: '所有城门均开放',
          });
          seen.push('isolate');
          return { possibilities: [contrary(2)] };
        }
        assert.equal(request.question, scope.question);
        if (schema.shape.relations) {
          assert.deepEqual(
            request.units.map((u) => u.line),
            [1, 3, 3],
          );
          assert.ok(request.units[1].claim.endsWith('[1]；'));
          assert.ok(!request.units[1].claim.includes('南门'));
          assert.equal(request.manuscriptContext.text, report);
          seen.push('read');
          return { relations: rows };
        }
        assert.deepEqual(Object.keys(request).sort(), [
          'approvedArithmetic',
          'pairs',
          'passages',
          'question',
        ]);
        assert.deepEqual(
          request.pairs.map((p) => p.evidence),
          [['1.1'], ['2.1']],
        );
        assert.doesNotMatch(
          JSON.stringify(request),
          /推翻|反例|force|verdict|counter/,
        );
        seen.push('test');
        return { judgments: checks };
      },
    },
    sources,
    [],
    scope,
  );
  const out = await inspect(report);
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0].clause, 2);
  assert.match(out.findings[0].claim, /推翻/);
  assert.ok(verifyLogic(report, sources, [], out.record));
  assert.equal((await inspect(report)).batches, 0);
  assert.deepEqual(seen, ['read', 'test', 'isolate']);
});

test('direction and force are checked independently of calibration and rhetorical labels', () => {
  for (const [force, accepted] of Object.entries({
    supports: ['entails', 'favors'],
    weakens: ['disfavors', 'excludes'],
    proves: ['entails'],
    refutes: ['excludes'],
    compatible: ['entails', 'favors', 'open', 'disfavors'],
    does_not_prove: ['favors', 'open', 'disfavors', 'excludes'],
    does_not_refute: ['entails', 'favors', 'open', 'disfavors'],
    ambiguous: [],
    necessary: [],
  })) {
    for (const direction of [
      'entails',
      'favors',
      'open',
      'disfavors',
      'excludes',
      'invalid',
    ])
      assert.equal(
        follows(force, judgment(1, direction)),
        accepted.includes(direction),
        force + ' ' + direction,
      );
  }
  assert.ok(follows('necessary', { direction: 'open', necessary: true }));
  assert.ok(!follows('necessary', { direction: 'favors', necessary: false }));
  assert.ok(!follows('necessary', { direction: 'excludes', necessary: true }));
});

test('multiple relationships in one unit must all survive replay against the same wording and source scope', () => {
  const targets = inferenceScope(sources, []).select(report, true);
  const relations = structuredClone(rows);
  relations[1].links[0].force = 'compatible';
  relations[1].links.push({
    premise: '北门开放',
    proposition: '南门也开放',
    force: 'does_not_prove',
    changeFrom: null,
  });
  const judgments = [checks[0], judgment(2, 'open'), { ...checks[1], id: 3 }];
  const saved = {
    manuscript: manuscriptId(report),
    evidence: logicEvidenceId(sources),
    relations,
    judgments,
    possibilities: [possible(1), possible(2), contrary(3)],
  };
  assert.equal(verifyLogic(report, sources, [], saved), undefined);
  const pairs = blindPairs(targets, relations);
  assert.equal(pairs.length, 3);
  assert.equal(logicIssues(targets, saved).length, 0);
  assert.ok(verifyLogic(report.replace('所有', '部分'), sources, [], saved));
  assert.ok(verifyLogic(report, sources.toReversed(), [], saved));
  assert.ok(verifyLogic(report, [record('北门尚未开放。'), sources[1]], [], saved));
  assert.ok(verifyLogic(report, sources, [], { ...saved, evidence: undefined }));
  for (const patch of [
    { possibilities: [] },
    { possibilities: [contrary(2)] },
    { possibilities: [possible(1), possible(2), { ...contrary(3), together: true }] },
    { judgments: judgments.slice(1) },
    { relations: rows },
    { relations: relations.toReversed() },
    { relations: [relations[0], { ...relations[1], links: [] }, relations[2]] },
    { judgments: [judgments[0], judgment(2, 'entails'), judgments[2]] },
    { judgments: [{ ...checks[0], evidence: ['2.1'] }, ...judgments.slice(1)] },
  ])
    assert.ok(verifyLogic(report, sources, [], { ...saved, ...patch }));
  assert.ok(readingIssue(targets, [rows[0], rows[2], rows[2]]));
  assert.ok(judgmentIssue(pairs, [...judgments, checks[1]]));
});

test('editing only the literal operator invalidates the reading even if the blinded pair stays exactly the same', async () => {
  let calls = 0;
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        calls++;
        const { units } = JSON.parse(messages[1].content);
        const { id } = JSON.parse(messages[1].content);
        if (id) return { possibilities: [id === 1 ? possible(1) : contrary(2)] };
        if (!units) return { judgments: checks };
        return {
          relations: [
            rows[0],
            arg(
              2,
              '北门开放',
              units[1].claim.includes('相容') ? 'compatible' : 'refutes',
            ),
            rows[2],
          ],
        };
      },
    },
    sources,
    [],
    scope,
  );
  assert.equal((await inspect(report)).findings.length, 1);
  const revised = report.replace('推翻了', '与之相容的命题为');
  const clean = await inspect(revised);
  assert.equal(clean.findings.length, 0);
  assert.equal(verifyLogic(revised, sources, [], clean.record), undefined);
  assert.equal(calls, 5);
});

test('a clipped JSON response cannot remove the end of a multi-page review', async () => {
  const lines = Array.from({ length: 68 }, (_, i) => '观察记录' + i + '[1]。');
  const calls = [];
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const { units } = JSON.parse(messages[1].content);
        if (units.length > 17)
          throw Object.assign(new Error('too long'), {
            finishReason: 'max_output_tokens',
          });
        calls.push(...units);
        return { relations: units.map(statement) };
      },
    },
    sources,
    [],
    scope,
  );
  const { record } = await inspect(lines.join('\n'));
  assert.deepEqual(
    calls.sort((a, b) => a.id - b.id).map((t) => t.claim),
    lines,
  );
  assert.deepEqual(
    record.relations.map((t) => t.id),
    lines.map((_, i) => i + 1),
  );
  const failing = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject() {
        throw Object.assign(new Error('too long'), { finishReason: 'length' });
      },
    },
    sources,
    [],
    scope,
  );
  await assert.rejects(failing(lines[0]), { finishReason: 'length' });
});

test('small context batches carry every whole target with local paragraph and multi-byte tail', async () => {
  const modelId = 'gpt-4';
  const lines = Array.from(
    { length: 41 },
    (_, i) =>
      '航线' +
      i +
      '。' +
      '🛰️比较组无对应记录，'.repeat(11) +
      '末尾限定' +
      i +
      '。',
  );
  const covered = [];
  const inspect = logicReviewer(
    {
      modelId,
      generateObject({ messages, schema }) {
        assert.ok(
          fitsModelContext({
            model: modelId,
            messages,
            response_format: zodResponseFormat(schema, 'object'),
            store: false,
          }),
        );
        const { units, paragraphs, manuscriptContext } = JSON.parse(
          messages[1].content,
        );
        assert.equal(manuscriptContext.scope, 'local');
        for (const t of units)
          assert.equal(
            paragraphs.find((p) => p.line === t.line).text,
            lines[t.line - 1],
          );
        covered.push(...units);
        return { relations: units.map(statement) };
      },
    },
    [],
    [],
    scope,
  );
  const { record, batches } = await inspect(lines.join('\n'));
  assert.ok(batches > 3);
  assert.deepEqual(
    record.relations.map((t) => t.id),
    Array.from({ length: 82 }, (_, i) => i + 1),
  );
  assert.equal(
    covered
      .sort((a, b) => a.id - b.id)
      .map((t) => t.claim)
      .join(''),
    lines.join(''),
  );
  const prev = '跨章的前提'.repeat(700) + '前提并不成立。';
  assert.equal(
    manuscriptContext('本期有变化。', { ...scope, prior: prev }, [], 'gpt-4o')([
      1,
    ]).manuscriptContext.preceding,
    prev,
  );
});

test('premise, counterexample or final branch omissions never pass as a complete review', async () => {
  for (const mode of [
    'missing clause',
    'bad pairing',
    'missing result',
    'evidence',
  ]) {
    const inspect = logicReviewer(
      {
        modelId: 'gpt-4o',
        generateObject({ schema }) {
          if (schema.shape.relations)
            return {
              relations:
                mode === 'missing clause'
                  ? rows.slice(0, -1)
                  : mode === 'bad pairing'
                    ? [...rows.slice(0, 2), arg(3, '')]
                    : rows,
            };
          return {
            judgments:
              mode === 'missing result'
                ? [checks[0]]
                : [checks[0], judgment(2, 'excludes', ['1.1'])],
          };
        },
      },
      sources,
      [],
      scope,
    );
    await assert.rejects(inspect(report), (e) =>
      e.stage?.startsWith('report.logic.'),
    );
  }
});

test('an invalid sibling cannot turn an argument into a statement or reverse a valid judgment on retry', async () => {
  let read = 0,
    judge = 0;
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ schema, messages }) {
        if (schema.shape.relations) {
          if (++read === 1) return { relations: [rows[0], rows[1], { id: 3 }] };
          return { relations: [rows[0], statement({ id: 2 }), rows[2]] };
        }
        if (schema.shape.possibilities) return { possibilities: [contrary(2)] };
        assert.equal(JSON.parse(messages[1].content).pairs.length, 2);
        if (++judge === 1)
          return { judgments: [checks[0], judgment(2, 'excludes', ['1.1'])] };
        return { judgments: [judgment(1, 'excludes', ['1.1']), checks[1]] };
      },
    },
    sources,
    [],
    scope,
  );
  const result = await inspect(report);
  assert.deepEqual([read, judge], [2, 2]);
  assert.deepEqual(result.record.relations, rows);
  assert.deepEqual(result.record.judgments, checks);
  assert.equal(result.findings.length, 1);
});

test('changes of force require both states and the independent judge gets no narrative rationale', async () => {
  const text = '改造后北门开放对全城门开放的证明已不再成立[1]。';
  const records = [
    record('古城北门在修复后开放，每个时段开放30分钟。'),
    record('unrelated text 15'),
  ];
  const before = {
    premise: '改造前北门开放',
    proposition: '所有城门均开放',
    force: 'proves',
    changeFrom: null,
  };
  const after = {
    ...before,
    premise: '改造后北门开放',
    force: 'does_not_prove',
    changeFrom: 1,
  };
  const context = {
    ...scope,
    analysis: 'editorial hints',
    book: {
      plan: {
        inputs: [
          { id: 'v', sourceIndex: 1, page: 0, decimal: '30', quote: '每个时段开放30分钟' },
          { id: 'extra', sourceIndex: 2, page: 0, decimal: '15', quote: 'unrelated text 15' },
        ],
        steps: [
          {
            id: 'r',
            operation: 'add',
            left: 'v',
            right: 'v',
            rationale: 'earlier verdict',
          },
          { id: 'combined', operation: 'add', left: 'r', right: 'extra' },
        ],
      },
      results: [
        { id: 'r', value: '60', display: '60', sectionIndex: 1 },
        { id: 'combined', value: '75', display: '75', sectionIndex: 1 },
      ],
    },
  };
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ messages, schema }) {
        const body = JSON.parse(messages[1].content);
        if (schema.shape.relations) {
          assert.deepEqual(body.units[0].measurementIds, ['v', 'r']);
          assert.doesNotMatch(messages[1].content, /combined|unrelated text/);
          return {
            relations: [{ id: 1, kind: 'argument', links: [before, after] }],
          };
        }
        if (schema.shape.possibilities) {
          assert.deepEqual(body, {
            id: 2,
            premise: after.premise,
            proposition: after.proposition,
          });
          return {
            possibilities: [{
              id: 2,
              together: true,
              premiseAlone: true,
              propositionAlone: false,
              basis: '其他城门可以关闭，也可以全部开放。',
            }],
          };
        }
        assert.doesNotMatch(
          messages[1].content,
          /editorial hints|earlier verdict|unrelated text|sectionIndex|force|证明/,
        );
        assert.deepEqual(body.approvedArithmetic, {
          inputs: [{ id: 'v', sourceIndex: 1, page: 0, decimal: '30' }],
          steps: [{ id: 'r', operation: 'add', left: 'v', right: 'v' }],
          results: [{ id: 'r', value: '60', display: '60' }],
        });
        assert.deepEqual(body.pairs.map((p) => p.measurementIds), [
          ['v', 'r'], ['v', 'r'],
        ]);
        return { judgments: [judgment(1, 'favors'), judgment(2, 'favors')] };
      },
    },
    records,
    [],
    context,
  );
  assert.deepEqual(
    (await inspect(text)).findings.map((f) => f.pair),
    [1],
  );
});

test('a valid contrary observation in the same passage cannot be substituted for the stated premise', async () => {
  const inspect = logicReviewer(
    {
      modelId: 'gpt-4o',
      generateObject({ schema, messages }) {
        if (schema.shape.relations) return { relations: rows };
        if (schema.shape.judgments)
          return {
            judgments: [
              judgment(1, 'excludes', ['1.1']),
              judgment(2, 'excludes', ['2.1']),
            ],
          };
        const item = JSON.parse(messages[1].content);
        assert.deepEqual(Object.keys(item).sort(), [
          'id',
          'premise',
          'proposition',
        ]);
        assert.equal(item.premise, item.id === 1 ? '北门开放' : '南门关闭');
        return {
          possibilities: [
            item.id === 1
              ? {
                  ...contrary(1),
                  together: true,
                  basis: '北门开放与所有城门开放可以并存。',
                }
              : contrary(2),
          ],
        };
      },
    },
    [record('北门开放，南门关闭。'), sources[1]],
    [],
    scope,
  );
  const result = await inspect(report);
  assert.deepEqual(
    result.findings.map((f) => f.pair),
    [1],
  );
  assert.match(result.findings[0].reason, /并存/);
  assert.equal(result.record.possibilities.length, 2);
});
