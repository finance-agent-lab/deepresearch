import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedAgenda, intent, unresolved } from './research-fixtures.mjs';
import { reviewAgenda } from '../src/lib/agents/search/reportAgendaReview.ts';
import { composeBlocks } from '../src/lib/agents/search/reportBlocks.ts';
import {
  challengeEvidencePlan,
  challengeEvidenceSchema,
} from '../src/lib/agents/search/reportChallengeEvidence.ts';
import { assessQuestions } from '../src/lib/agents/search/reportQuestions.ts';
import { observationReviewer } from '../src/lib/agents/search/reportObservationReview.ts';

const target = '六月一日全线各站末班车均准点到达';
const sections = ['目录', '到站记录'];
const scope = {
  title: null,
  sectionCount: 2,
  headings: [
    { text: sections[0], role: 'format', children: [] },
    { text: sections[1], role: 'body', children: [] },
  ],
  tasks: [],
  challenges: ['东站', '西站'].map((station) => ({
    wording: station + '记录能否反驳上述说法', target, interpretations: [],
  })),
};
const plan = challengeEvidencePlan(scope, sections, [2, 2]);
const east = '六月一日东站末班车实际到达与计划一致。';
const west = '六月一日西站末班车实际到达比计划晚五分钟。';
const sources = [
  {
    content: '[PDF 第 3 页]\n' + east + '\n[PDF 第 17 页]\n' + east,
    metadata: { evidenceType: 'excerpt', url: 'https://rail.example/east.pdf' },
  },
  {
    content: west,
    metadata: { evidenceType: 'excerpt', url: 'https://rail.example/west' },
  },
];
const first = { requestIndex: 1, sourceIndex: 1, page: 17, quote: east, gap: '' };
const last = { requestIndex: 2, sourceIndex: 2, page: 0, quote: west, gap: '' };
const gap = '缺少西站实际到达记录，无法判定该站是否晚点。';
const missing = { requestIndex: 2, sourceIndex: 0, page: 0, quote: '', gap };
const pending = { ...unresolved(2), next: 'original' };
const verified = {
  ...pending, status: 'verified', next: 'none', rival: 'supported',
  counter: true, counterTo: target, impact: '西站晚点排除了全线各站末班车均准点的说法。',
  contrast: { sourceIndex: 2, page: 0, quote: west },
};

test('a real quote for the wrong subject cannot close a second request, even after regrouping', async () => {
  const wrong = { ...first, requestIndex: 2 };
  const batches = [];
  const check = observationReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      const { question, items, records } = JSON.parse(messages[1].content);
      assert.equal(question, target);
      batches.push(items.map((item) => item.id));
      return { reviews: items.map(({ id, request, quote, page, record }) => {
        assert.equal(request.wording, scope.challenges[id - 1].wording);
        assert.equal('counter' in request, false);
        assert.equal(page, quote === east ? 17 : 0);
        assert.ok(records[record - 1].content.includes(quote));
        return id === 2 && quote === east
          ? { id, verdict: 'unsupported', basis: '东站记录没有说明西站实际到达时间。' }
          : { id, verdict: 'supported', basis: '该站的班次、日期及到达记录均相符。' };
      }) };
    },
  });
  const run = (rows) => check(target, [], plan.requests, { challengeEvidence: rows }, sources);
  assert.equal(plan.issue([first, wrong], sources), undefined);
  assert.match(await run([first, wrong]), /东站记录没有说明西站/);
  assert.match(await run([{ ...first, gap: '另需核实始发时间。' }, wrong]), /"requestIndex":2/);
  assert.equal(await run([first, last]), undefined);
  assert.equal(await run([first, missing]), undefined);
  assert.deepEqual(batches, [[1, 2], [2]]);
});

test('one observation can address a task and a challenge without adopting a verdict', async () => {
  const task = {
    wording: '东站是否准点', question: '东站实际到达时间与计划相符吗？',
    taskIndex: 1, sectionIndex: 2,
  };
  const check = observationReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      const { items, records } = JSON.parse(messages[1].content);
      assert.equal(records.length, 1);
      assert.deepEqual(items.map((item) => item.record), [1, 1]);
      assert.deepEqual(items.map((item) => item.request), [task, plan.requests[0]]);
      return { reviews: items.map(({ id }) => ({
        id, verdict: 'supported', basis: '同一站点的计划和实到对照。'
      })) };
    },
  });
  assert.equal(await check(target, [task], [plan.requests[0]], {
    taskEvidence: [{ taskIndex: 1, sourceIndex: 1, page: 17, quote: east, gap: '' }],
    challengeEvidence: [first],
  }, sources), undefined);
});

test('each objection needs its own ordered row and substantive chapter', () => {
  assert.deepEqual(plan.requests, scope.challenges.map((item, i) => ({
    ...item, requestIndex: i + 1, sectionIndex: 2,
  })));
  for (const assignment of [undefined, [2], [2, 1], [2, 3], [2, 1.5], [2, 2, 2]])
    assert.throws(() => challengeEvidencePlan(scope, sections, assignment), /Invalid research plan/);
  for (const rows of [undefined, [], [first], [first, first], [last, first], [first, last, last]]) {
    assert.ok(plan.issue(rows, sources));
    assert.throws(() => plan.apply(rows, [{ gap: '' }, { gap: '' }], sources));
  }
  const taskRow = { taskIndex: 2, sourceIndex: 2, page: 0, quote: west, gap: '' };
  assert.equal(challengeEvidenceSchema.safeParse([first, taskRow]).success, false);
  assert.match(plan.issue([first, taskRow], sources), /challengeEvidence/);
});

test('reselection changes source indices while each physical page stays pinned', () => {
  const swapped = [sources[1], sources[0]];
  assert.ok(plan.issue([first, last], swapped));
  const rows = [{ ...first, sourceIndex: 2 }, { ...last, sourceIndex: 1 }];
  assert.equal(plan.issue(rows, swapped, [verified]), undefined);
  const found = plan.apply(rows, [{ gap: '' }, { gap: '' }], swapped);
  assert.deepEqual(found.map((p) => [p.sectionIndex, p.sourceIndex, p.page, p.quote]), [
    [2, 2, 17, east], [2, 1, undefined, west],
  ]);
  assert.ok(found.every((p) => !p.challenge));
  for (const page of [0, 4, 17.5])
    assert.ok(plan.issue([{ ...first, page }, last], sources));
  assert.ok(plan.issue([first, { ...last, page: 17 }], sources));
  assert.ok(plan.issue([first, { ...last, quote: '西站当日所有车次均准点到达。' }], sources));
});

test('a missing final observation survives merging, blocks closure and must survive replay', () => {
  const rows = [first, missing];
  assert.equal(plan.issue(rows, sources, [pending]), undefined);
  for (const parent of [verified, { ...pending, next: 'none' }, unresolved(3)])
    assert.ok(plan.issue(rows, sources, [parent]));
  assert.ok(plan.issue([first, { ...missing, gap: ' ' }], sources, [pending]));
  const prior = '记录仅有末班车。';
  const coverage = [{ gap: '' }, { gap: prior }];
  const hits = plan.apply(rows, coverage, sources);
  assert.deepEqual(hits.map((p) => p.quote), [east]);
  plan.apply(rows, coverage, sources);
  assert.deepEqual(coverage, [{ gap: '' }, { gap: prior + ' ' + gap }]);
  assert.ok(plan.recordIssue(rows, sources, [{ ...pending, missing: prior }]));
  assert.equal(plan.recordIssue(rows, sources, [
    { ...pending, missing: coverage[1].gap },
  ]), undefined);
  assert.ok(plan.recordIssue(rows, sources, [{ ...verified, missing: coverage[1].gap }]));
});

test('two gaps in one chapter remain separately required until each observation arrives', () => {
  const eastGap = '东站缺少到达时刻，无法判断其是否与计划相符。';
  const rows = [{ ...missing, requestIndex: 1, gap: eastGap }, missing];
  const coverage = [{ gap: '' }, { gap: '' }];
  assert.equal(plan.issue(rows, [], [pending]), undefined);
  assert.deepEqual(plan.apply(rows, coverage, []), []);
  assert.equal(coverage[1].gap, eastGap + ' ' + gap);
  for (const single of [gap, eastGap])
    assert.ok(plan.recordIssue(rows, [], [{ ...pending, missing: single }]));
  assert.equal(plan.recordIssue(rows, [], [{ ...pending, missing: coverage[1].gap }]), undefined);
  assert.equal(plan.recordIssue([first, missing], sources, [{ ...pending, missing: gap }]), undefined);
});

test('a provisional observation may inform a gap but cannot resolve it', () => {
  const provisional = [
    sources[0],
    { ...sources[1], metadata: { ...sources[1].metadata, unverified: true } },
  ];
  assert.ok(plan.issue([first, last], provisional, [verified]));
  const limited = { ...last, gap: '西站图像读数尚未核验，不能据此认定晚点。' };
  const rows = [first, limited];
  assert.equal(plan.issue(rows, provisional, [pending]), undefined);
  assert.ok(plan.issue(rows, provisional, [verified]));
  const coverage = [{ gap: '' }, { gap: '' }];
  const found = plan.apply(rows, coverage, provisional);
  assert.equal(found[1].needsReview, true);
  assert.equal(coverage[1].gap, limited.gap);
});

test('the parent can close only after the final gap is resolved and the contrast qualifies', () => {
  const design = { chapters: [{}, {
    question: target + '吗？', alternative: '至少一站晚点', evidence: '同日各站实际到达记录',
  }] };
  function assess(rows, test) {
    const coverage = [
      { sectionIndex: 1, sourceIndex: 0, page: 0, quote: '', gap: '' },
      { sectionIndex: 2, sourceIndex: 1, page: 17, quote: east, gap: '' },
    ];
    plan.apply(rows, coverage, sources);
    return assessQuestions(design, sections, coverage, [test], sources, [], [], true, scope)[0];
  }
  const open = assess([first, missing], pending);
  assert.equal(open.status, 'partial');
  assert.equal(open.missing, gap);
  const withoutContrast = { ...verified, counter: false, counterTo: null, contrast: null };
  assert.equal(assess([first, last], withoutContrast).status, 'partial');
  const closed = assess([first, last], verified);
  assert.equal(closed.status, 'verified');
  assert.equal(closed.missing, '');
  assert.deepEqual(closed.counter.map((p) => p.quote), [west]);
  assert.equal(plan.recordIssue([first, last], sources, [closed]), undefined);
});

test('an observation can be located without supplying an unstated proposition', () => {
  const unstated = { wording: '请核对东站的异议', target: null, interpretations: [] };
  const single = challengeEvidencePlan({ ...scope, challenges: [unstated] }, sections, [2]);
  assert.deepEqual(single.requests[0], { ...unstated, requestIndex: 1, sectionIndex: 2 });
  assert.equal(single.issue([first], sources, [verified]), undefined);
  const coverage = [{ gap: '' }, { gap: '' }];
  const [found] = single.apply([first], coverage, sources);
  assert.equal(found.challenge, undefined);
  assert.equal(coverage[1].gap, '');
});

function agenda(adjust, onApproval, fixedChallenges) {
  const titles = [...sections, '发车记录'];
  const requestScope = {
    ...scope, sectionCount: 3,
    headings: [...scope.headings, { text: titles[2], role: 'body', children: [] }],
  };
  const input = {
    followUp: [target, ...scope.challenges.map((c) => c.wording)].join('。'),
    chatHistory: [],
    config: { llm: {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const payload = JSON.parse(messages[1].content);
        assert.deepEqual(payload.challenges, scope.challenges);
        assert.deepEqual(payload.fixedChallenges, fixedChallenges);
        const result = approvedAgenda(messages);
        adjust(result.challengeChecks);
        return result;
      },
    } },
  };
  return reviewAgenda(input, intent({ customOutline: true, requestScope }), titles,
    { question: target + '吗？' }, onApproval, undefined, undefined, fixedChallenges);
}

test('an agenda with only challenges returns both assignments and repairs an omitted last row', async () => {
  let calls = 0;
  const approvals = [];
  const issue = await agenda((checks) => {
    if (++calls === 1) checks.pop();
  }, (...args) => approvals.push(args));
  assert.equal(issue, undefined);
  assert.equal(calls, 2);
  assert.deepEqual(approvals, [[[], undefined, [2, 2], undefined]]);
  assert.equal(await agenda(() => {}, (...args) => approvals.push(args), [2, 2]), undefined);
  assert.deepEqual(approvals[1], approvals[0]);
});

test('a revised agenda cannot move, reorder, duplicate or omit fixed challenges', async () => {
  for (const change of [
    (checks) => { checks[1].sectionIndex = 3; },
    (checks) => { checks[1].sectionIndex = 1; },
    (checks) => checks.reverse(),
    (checks) => { checks[1] = checks[0]; },
    (checks) => checks.pop(),
  ]) {
    let approved = false;
    await assert.rejects(agenda(change, () => { approved = true; }, [2, 2]),
      { stage: 'report.agenda' });
    assert.equal(approved, false);
  }
});

test('a genuine objection to a fixed chapter goes straight back to the planner', async () => {
  let calls = 0;
  const issue = await agenda((checks) => {
    calls++;
    checks[1] = { requestIndex: 2, sectionIndex: 0, childIndex: 0, issue: '改写后漏掉西站的到站记录' };
  }, assert.fail, [2, 2]);
  assert.match(issue, /改写后漏掉西站的到站记录/);
  assert.equal(calls, 1);
});

test('each challenge follows its assigned child through drafting and revision in a different order', async () => {
  const nested = structuredClone(scope);
  const children = nested.headings[1].children = ['西站', '东站'];
  const positions = [2, 1];
  let assignments;
  const input = {
    followUp: '先写西站，再写东站。' + target, chatHistory: [],
    config: { llm: {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const answer = approvedAgenda(messages);
        for (const [i, row] of answer.challengeChecks.entries()) row.childIndex = positions[i];
        return answer;
      },
    } },
  };
  const review = (fixed) => reviewAgenda(input, intent({ customOutline: true, requestScope: nested }),
    sections, { question: target }, (_, __, chapters, childIds) => {
      assignments = challengeEvidencePlan(nested, sections, chapters, childIds).requests;
    }, undefined, undefined, [2, 2], fixed);
  assert.equal(await review([2, 1]), undefined);
  assert.deepEqual(assignments.map((r) => r.childIndex), [2, 1]);
  await assert.rejects(review([1, 2]), { stage: 'report.agenda' });
  positions[1] = 3;
  await assert.rejects(review(undefined), { stage: 'report.agenda' });

  const parts = [
    '## 到站记录\n### 西站\n' + west,
    '西站提供了一个反例。', '### 东站\n' + east, '东站的记录与全线准点相容。',
  ];
  const combined = await composeBlocks([], 4, async (messages, n) => {
    const instruction = messages.at(-1).content;
    if (n % 2 === 1) {
      assert.ok(instruction.includes('taskIndex values [' + (n === 1 ? 1 : 2) + ']'));
      assert.doesNotMatch(instruction, /requestIndex values/);
    } else {
      assert.ok(instruction.includes('requestIndex values [' + (n === 2 ? 2 : 1) + ']'));
      assert.doesNotMatch(instruction, /taskIndex values/);
    }
    if (n > 1) assert.equal(messages[0].content, parts.slice(0, n - 1).join('\n\n'));
    return parts[n - 1];
  }, undefined, children, [1, 2], [1, 2], assignments);
  assert.equal(combined, parts.join('\n\n'));
});

test('multiple challenges keep their own turn even without named child headings', async () => {
  const parts = ['## 到站记录\n' + east, west];
  await composeBlocks([], 2, async (messages, n) => {
    assert.ok(messages.at(-1).content.includes('requestIndex values [' + n + ']'));
    return parts[n - 1];
  }, undefined, [], [], [], plan.requests);
  await assert.rejects(composeBlocks([], 2, assert.fail, undefined, [], [], [],
    [plan.requests[0], plan.requests[0]]), /Invalid research plan/);
});
