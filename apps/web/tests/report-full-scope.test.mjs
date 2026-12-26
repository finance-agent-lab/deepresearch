import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedAgenda, intent, reviewedWindows } from './research-fixtures.mjs';
import { reviewAgenda } from '../src/lib/agents/search/reportAgendaReview.ts';
import { intentIssue } from '../src/lib/agents/search/reportIntent.ts';
import { reportContext, searchReviewText } from '../src/lib/agents/search/reportContext.ts';
import { isFormatSection, outlineIssue } from '../src/lib/agents/search/requestScope.ts';
import { challengeReviewer } from '../src/lib/agents/search/reportLogic.ts';
import {
  challengeIssue, challengePairs, logicEvidenceId, manuscriptId, replayChallenges,
} from '../src/lib/agents/search/reportLogicScope.ts';
import { inferenceScope } from '../src/lib/agents/search/reportInferenceScope.ts';
import {
  composeBlocks, streamApprovedReport, writingSchedule,
} from '../src/lib/agents/search/reportBlocks.ts';
import { originalReader } from '../src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { distributedRank, windowReviewIssue, windowReviewer } from '../src/lib/agents/search/windowReview.ts';

const request = '先给一句判断，再写《摘要》与《附录》。评估东站的异议。';
const challenge = { wording: '评估东站的异议', target: null, interpretations: [] };
const scope = {
  title: null,
  sectionCount: 2,
  headings: [
    { text: '摘要', role: 'body', children: [] },
    { text: '附录', role: 'supplement', children: [] },
  ],
  tasks: [],
  challenges: [challenge],
};

test('only applicable user turns can identify a disputed claim or exempt a chapter', () => {
  const earlier = '所有晚班车均按时到达';
  const decision = intent({ customOutline: true, requestScope: scope });
  assert.equal(intentIssue(decision, request, [earlier]), undefined);
  assert.equal(isFormatSection('摘要', scope), false);
  assert.equal(isFormatSection('附录', scope), false);
  assert.ok(outlineIssue(scope, ['摘要']));
  const named = {
    ...decision,
    requestScope: { ...scope, challenges: [{ ...challenge, target: earlier }] },
  };
  assert.ok(intentIssue(named, request, [earlier]));
  assert.equal(intentIssue({ ...named, firstRelevantTurn: 1 }, request, [earlier]), undefined);
  assert.ok(intentIssue({ ...named, firstRelevantTurn: 1 }, request, ['另一个问题']));
  const input = {
    config: { fileIds: [] },
    chatHistory: [
      { role: 'user', content: '撤销的范围' },
      { role: 'assistant', content: earlier },
      { role: 'user', content: '只讨论工作日' },
    ],
  };
  assert.deepEqual(reportContext(input, { ...decision, firstRelevantTurn: 2 }).previous,
    ['只讨论工作日']);
  const redacted = searchReviewText('只查工作日，https://example.org/x?a=b。保留末段，token=private123；不推测。');
  assert.match(redacted, /只查工作日/);
  assert.match(redacted, /保留末段/);
  assert.match(redacted, /不推测/);
  assert.doesNotMatch(redacted, /example\.org|private123/);
});

test('an independent scope objection reaches the planner unchanged, without voting it away', async () => {
  let calls = 0;
  const input = {
    followUp: request,
    chatHistory: [{ role: 'assistant', content: '先前未经核实的判断' }],
    config: { llm: {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        calls++;
        assert.deepEqual(JSON.parse(messages[1].content).previousUserTurns, []);
        const review = approvedAgenda(messages);
        review.challengeChecks[0].issue = '尚未说明异议针对哪一命题';
        return review;
      },
    } },
  };
  const problem = await reviewAgenda(input, intent({ requestScope: scope }),
    ['摘要', '附录'], { question: '东站的异议为何不成立？' });
  assert.match(problem, /尚未说明异议针对哪一命题/);
  assert.equal(calls, 1);
});

test('a correct second clause cannot stand in for the requested first clause on the same line', async () => {
  const text = '东站按时到达与全线准点相容；西站晚点可以推翻全线准点。';
  const targets = inferenceScope([], []).select(text, true);
  assert.equal(targets.length, 2);
  const relations = targets.map(({ id }, i) => ({
    id, kind: 'argument',
    links: [{
      premise: i ? '西站晚点' : '东站按时到达',
      force: i ? 'refutes' : 'compatible',
      changeFrom: null,
      proposition: '全线准点',
    }],
  }));
  const pairs = challengePairs(targets, relations);
  const requests = [{ ...challenge, target: '全线准点' }];
  const checks = [{
    requestIndex: 1, resolution: 'explicit',
    answers: [{ line: 1, quote: '东站按时到达与全线准点相容', pair: 1 }],
  }];
  const saved = {
    manuscript: manuscriptId(text), evidence: logicEvidenceId([]), relations,
    judgments: [
      { id: 1, direction: 'favors', necessary: false, evidence: [], basis: '东站按时与全线准点相容。' },
      { id: 2, direction: 'excludes', necessary: false, evidence: [], basis: '西站晚点是全线准点的反例。' },
    ],
    possibilities: [{
      id: 1, together: true, premiseAlone: true, propositionAlone: false,
      basis: '东站按时不排除其他站晚点。',
    }, {
      id: 2, together: false, premiseAlone: true, propositionAlone: true,
      basis: '有晚点就不能全部准点。',
    }],
  };
  let calls = 0;
  const review = challengeReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      calls++;
      const { requests: items, manuscriptContext } = JSON.parse(messages[1].content);
      assert.equal(manuscriptContext.text, text);
      const [answer] = items[0].answers;
      assert.equal(answer.premise, '东站按时到达');
      assert.equal(answer.proposition, '全线准点');
      assert.equal('force' in answer, false);
      assert.equal('direction' in answer, false);
      return { reviews: [{
        id: 1, verdict: 'matched', basis: '东站的评价直接指向全线准点。',
        readings: [{ pair: 1, force: 'compatible' }],
      }] };
    },
  }, '东站按时到达能否反驳全线准点？', requests, []);
  const logic = { record: saved, pairs };
  const { verified, issues } = await review(text, logic, checks);
  assert.deepEqual(issues, []);
  assert.equal((await review(text, logic, checks)).batches, 0);
  assert.equal(calls, 1);
  assert.equal(replayChallenges(text, [], [], requests, saved, verified), undefined);
  assert.ok(replayChallenges(text, [], [], requests, saved, checks));
  assert.ok(replayChallenges(text, [], [], requests, { ...saved, judgments: [] }, verified));
  assert.ok(replayChallenges(text, [], [], [{ ...challenge, target: '部分准点' }], saved, verified));
  assert.ok(replayChallenges(text + '改稿。', [], [], requests, saved, verified));
  const altered = structuredClone(verified);
  altered[0].answers[0].quote = '按时到达与全线准点相容';
  assert.ok(replayChallenges(text, [], [], requests, saved, altered));
  assert.ok(challengeIssue(text, [challenge], pairs, checks, []));
  assert.ok(challengeIssue(text, requests, pairs, checks, [text]));
  assert.ok(challengeIssue(text, [...requests, { ...challenge, target: '东站准点' }],
    pairs, [...checks, { ...checks[0], requestIndex: 2 }], []));
  checks[0].answers[0].pair = 2;
  assert.ok(challengeIssue(text, requests, pairs, checks, []));
});

test('quoted code cannot substitute for a prose disclosure of an unresolved challenge', () => {
  const checks = [{
    requestIndex: 1, resolution: 'unspecified',
    answers: [{ line: 2, quote: '无法判断这个对象', pair: 0 }],
  }];
  assert.ok(challengeIssue('~~~text\n无法判断这个对象。\n~~~', [challenge], [], checks, []));
});

test('two readings of one clause retain a disputed proposition or reversed force across protocol repairs', async () => {
  const text = '东侧开放与两侧均开放相容，但不能证明西侧开放。';
  const targets = inferenceScope([], []).select(text, true);
  const requests = [
    { wording: '东侧开放与两侧均开放相冲突吗', target: '两侧均开放', interpretations: [] },
    { wording: '东侧开放能否证明西侧开放', target: '西侧开放', interpretations: [] },
  ];
  const links = requests.map(({ target }, i) => ({
    premise: '东侧开放', proposition: target, changeFrom: null,
    force: i ? 'does_not_prove' : 'compatible',
  }));
  const relations = [{ id: 1, kind: 'argument', links }];
  const pairs = challengePairs(targets, relations);
  const record = {
    manuscript: manuscriptId(text), evidence: logicEvidenceId([]), relations,
    judgments: [
      { id: 1, direction: 'favors', necessary: false, evidence: [], basis: '东侧开放不排除两侧同时开放。' },
      { id: 2, direction: 'open', necessary: false, evidence: [], basis: '西侧可能开放也可能未开放。' },
    ],
    possibilities: [
      { id: 1, together: true, premiseAlone: true, propositionAlone: false, basis: '东侧开放时西侧可以开放。' },
      { id: 2, together: true, premiseAlone: true, propositionAlone: true, basis: '两侧可以独立开放。' },
    ],
  };
  const checks = ['东侧开放与两侧均开放相容', '但不能证明西侧开放'].map((quote, i) => ({
    requestIndex: i + 1, resolution: 'explicit', answers: [{ line: 1, quote, pair: i + 1 }],
  }));
  assert.equal(challengeIssue(text, requests, pairs, checks, []), undefined);
  const ok = links.map(({ force }, i) => ({
    id: i + 1, verdict: 'matched', basis: '观察与目标一致。', readings: [{ pair: i + 1, force }],
  }));
  const unsupported = {
    id: 1, verdict: 'unsupported', basis: '题目要求的对象与引用不符。', readings: [],
  };
  const reversed = { ...ok[0], readings: [{ pair: 1, force: 'refutes' }] };
  for (const [initial, repaired] of [
    [unsupported, ok[0]],
    [reversed, ok[0]],
    [ok[0], reversed],
  ]) {
    let calls = 0;
    const review = challengeReviewer({
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        calls++;
        assert.equal(JSON.parse(messages[1].content).requests.length, 2);
        return { reviews: calls === 1 ? [initial, { ...ok[1], id: 3 }] : [repaired, ok[1]] };
      },
    }, requests.map((r) => r.wording).join('？'), requests, []);
    const { verified, issues, disputedClauses } = await review(text, { record, pairs }, checks);
    assert.equal(calls, 2);
    assert.equal(issues.length, 1);
    assert.deepEqual(disputedClauses, [{ line: 1, claim: targets[0].claim }]);
    assert.equal(replayChallenges(text, [], [], requests, record, verified), issues[0]);
  }
});

test('a multi-answer rejection cannot silently target an unrelated first line', async () => {
  const quotes = ['东站晚点足以否定全线准点', '西站按时足以证明全线准点'];
  const text = quotes.join('。\n') + '。';
  const targets = inferenceScope([], []).select(text, true);
  const relations = targets.map(({ id }, i) => ({
    id, kind: 'argument', links: [{
      premise: i ? '西站按时' : '东站晚点', proposition: '全线准点',
      force: i ? 'proves' : 'refutes', changeFrom: null,
    }],
  }));
  const pairs = challengePairs(targets, relations);
  const record = {
    manuscript: manuscriptId(text), evidence: logicEvidenceId([]), relations,
    judgments: targets.map(({ id }) => ({
      id, direction: id === 1 ? 'excludes' : 'favors', necessary: false, evidence: [], basis: '单站不足以确认全部。',
    })),
    possibilities: [],
  };
  const checks = [{
    requestIndex: 1, resolution: 'explicit',
    answers: quotes.map((quote, i) => ({ line: i + 1, quote, pair: i + 1 })),
  }];
  for (const pair of [2, 0, 999]) {
    const inspect = challengeReviewer({
      modelId: 'gpt-4o',
      generateObject() {
        return { reviews: [{
          id: 1, verdict: 'unsupported', basis: '西站例子无法推出所有车站都准点。',
          readings: pair ? [{ pair, force: null }] : [],
        }] };
      },
    }, '各站表现与全线准点的关系是什么？', [{ ...challenge, target: '全线准点' }], []);
    const result = await inspect(text, { record, pairs }, checks);
    assert.equal(result.issues.length, 1);
    assert.equal(result.unlocated, pair !== 2);
    assert.deepEqual(result.disputedClauses, pair === 2 ? [{ line: 2, claim: targets[1].claim }] : []);
    assert.doesNotMatch(result.issues[0], /第1行/);
  }
});

test('whole challenge requests are batched through the final one and reused only on the same manuscript', async () => {
  const requests = Array.from({ length: 14 }, (_, i) => ({
    ...challenge, wording: '评估第' + (i + 1) + '项质疑',
  }));
  const paragraphs = requests.map((_, i) => '第' + (i + 1) + '项未说明所质疑的判断。');
  const checks = paragraphs.map((quote, i) => ({
    requestIndex: i + 1, resolution: 'unspecified', answers: [{ line: i + 1, quote, pair: 0 }],
  }));
  const received = [];
  const review = challengeReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      const { requests: batch, manuscriptContext } = JSON.parse(messages[1].content);
      received.push(batch.map((item) => item.id));
      return { reviews: batch.map(({ id, answers }) => {
        assert.equal(manuscriptContext.text.split('\n')[answers[0].line - 1], paragraphs[id - 1]);
        assert.equal('paragraph' in answers[0], false);
        return { id, verdict: 'matched', basis: '已明确说明缺少目标命题。', readings: [{ pair: 0, force: null }] };
      }) };
    },
  }, requests.map((r) => r.wording).join('，'), requests, []);
  const text = paragraphs.join('\n');
  const inspect = async (report) => {
    const relations = inferenceScope([], []).select(report, true)
      .map(({ id }) => ({ id, kind: 'statement', links: [] }));
    const record = {
      manuscript: manuscriptId(report), evidence: logicEvidenceId([]),
      relations, judgments: [], possibilities: [],
    };
    const result = await review(report, { record, pairs: [] }, checks);
    assert.equal(replayChallenges(report, [], [], requests, record, result.verified), undefined);
    return result.batches;
  };
  assert.equal(await inspect(text), 2);
  assert.deepEqual(received.flat().sort((a, b) => a - b), checks.map((c) => c.requestIndex));
  assert.equal(await inspect(text), 0);
  assert.equal(await inspect(text + '\n其他说明。'), 2);
});

const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt', url: 'https://example.org/archive', plainBody: true },
});

test('ranking requires every span in order and quotes from that exact span', () => {
  const batch = ['初稿', '中间定义', '末尾更正'].map(source);
  const review = reviewedWindows(batch.map((s, i) => ({ ...s, index: i + 1 })),
    (s) => s.index === 3 ? 'decisive' : true);
  assert.equal(windowReviewIssue(batch, review), undefined);
  assert.ok(windowReviewIssue(batch, { ...review, reviewed: review.reviewed.slice(0, 1) }));
  assert.ok(windowReviewIssue(batch, { ...review, priority: [1, 2] }));
  review.reviewed[2].quote = '初稿';
  assert.ok(windowReviewIssue(batch, review));
  assert.deepEqual(distributedRank([[1, 2], [], [3], [4], [5], [6, 7]]),
    [1, 6, 4, 3, 5, 2, 7]);
});

test('input pressure divides complete needs without losing the late decisive reading or counting a source twice', async () => {
  const record = source('勘误：停运日期只限周末，法定节假日另行通知。');
  const needs = ['东站', '西站', '末班车'].map((name) => ({
    question: name + '是否停运？', alternative: '改道', missing: '取决于日期，不能忽略节假日。',
  }));
  const seen = [];
  let calls = 0;
  const review = windowReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      calls++;
      const [, scope, ...records] = messages[1].content.split('\n');
      const focus = JSON.parse(scope);
      assert.deepEqual(focus.missingFiles, ['附件']);
      if (focus.needs.length > 1) throw new Error('Report context exhausted');
      seen.push(focus.needs[0]);
      return reviewedWindows(records.map(JSON.parse), () =>
        focus.needs[0].question === needs[2].question ? 'decisive' : false);
    },
  }, '核对公告', (s) => s.content);
  for (let i = 0; i < 2; i++) {
    const result = await review([[record]], new Map(), { needs, missingFiles: ['附件'] });
    assert.equal(result.examined, 1);
    assert.equal(result.readings, 3);
    assert.deepEqual([...result.decisive], [record]);
    assert.deepEqual(seen, needs);
    assert.equal(calls, 5);
  }
});

test('a repaired sibling cannot erase an anchored correction from the last record', async () => {
  const batch = ['较早的记录。', '例外条款只见于末页。'].map(source);
  const empty = {
    reviewed: [1, 2].map((index) => ({ index, relevance: 'unrelated', quote: '' })),
    priority: [],
  };
  for (const defect of ['schema', 'priority', 'invented', 'duplicate']) {
    let calls = 0;
    const review = windowReviewer({
      modelId: 'gpt-4o',
      generateObject() {
        if (++calls > 1) return empty;
        const last = {
          index: 2, relevance: 'decisive',
          quote: defect === 'invented' ? batch[0].content : batch[1].content,
        };
        const first = defect === 'schema' ? { index: 1 } :
          defect === 'duplicate' ? last : empty.reviewed[0];
        return { reviewed: [first, last], priority: [] };
      },
    }, '核对范围', (s) => s.content);
    for (let i = 0; i < 2; i++) {
      const { decisive, examined } = await review([batch], new Map(), '');
      assert.equal(examined, 2);
      assert.deepEqual([...decisive], ['schema', 'priority'].includes(defect) ? [batch[1]] : []);
      assert.equal(calls, 2);
    }
  }
});

test('a shifted warning needs one valid record number and a quote unique to that record', async () => {
  const shared = '适用范围按公告执行。';
  const batch = [shared + '原始班次。', '第二站运行记录。', shared + '末页撤销了夜班。'].map(source);
  const empty = reviewedWindows(batch.map((r, i) => ({ ...r, index: i + 1 })), () => false);
  const last = { index: 3, relevance: 'decisive', quote: '末页撤销了夜班。' };
  const second = { index: 2, relevance: 'decisive', quote: batch[1].content };
  for (const [reviewed, expected] of [
    [[last], [3]],
    [[last, empty.reviewed[0], second], [2, 3]],
    [[last, { index: 3 }], []],
    [[last, last], []],
    [[{ ...last, quote: shared }], []],
    [[{ ...last, quote: batch[1].content }], []],
    [[{ ...last, index: 0 }, { ...last, index: 4 }, { ...last, index: 1.5 }], []],
  ]) {
    const rejected = { reviewed, priority: [3] };
    assert.ok(windowReviewIssue(batch, rejected));
    let calls = 0;
    const review = windowReviewer({
      modelId: 'gpt-4o',
      generateObject() { return ++calls === 1 ? rejected : empty; },
    }, '重新核对更正', (s) => s.content);
    for (const records of [batch, structuredClone(batch)]) {
      const result = await review([records], new Map(), '');
      assert.equal(result.examined, records.length);
      assert.deepEqual(result.ranked, [[]]);
      assert.deepEqual([...result.decisive], expected.map((index) => records[index - 1]));
      assert.equal(result.decisiveQuotes.size, expected.length);
      for (const index of expected) {
        assert.ok(result.decisive.has(records[index - 1]));
        assert.deepEqual(result.decisiveQuotes.get(records[index - 1]),
          new Set([index === 3 ? last.quote : second.quote]));
      }
      assert.equal(calls, 2);
    }
  }
});

test('a retained warning keeps its original index through smaller record or need batches', async () => {
  const batch = ['第一站。', '第二站。', '末页更正取消原定班次。'].map(source);
  const focus = { needs: ['东线', '西线'].map((name) => ({
    question: name, missing: '核对例外范围及生效时刻。'.repeat(80),
  })) };
  for (const axis of ['records', 'needs']) {
    let calls = 0;
    const review = windowReviewer({
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        if (++calls === 1) return {
          reviewed: [{ index: 3, relevance: 'decisive', quote: batch[2].content }],
          priority: [3],
        };
        if (calls === 2) {
          if (axis === 'records')
            throw Object.assign(new Error('output limit'), { finishReason: 'length' });
          throw new Error('Report context exhausted');
        }
        const [, need, ...lines] = messages[1].content.split('\n');
        assert.equal(JSON.parse(need).needs.length, axis === 'needs' ? 1 : 2);
        return reviewedWindows(lines.map(JSON.parse), () => false);
      },
    }, '核对公告', (s) => s.content);
    for (const records of [batch, structuredClone(batch)]) {
      const result = await review([records], new Map(), focus);
      assert.equal(result.examined, 3);
      assert.equal(result.readings, axis === 'records' ? 3 : 6);
      assert.equal(result.decisive.size, 1);
      assert.ok(result.decisive.has(records[2]));
      assert.deepEqual(result.decisiveQuotes.get(records[2]), new Set([batch[2].content]));
      assert.equal(calls, 4);
    }
  }
});

test('different needs and a repaired review preserve every exact decisive quote from one window', async () => {
  const first = '东线\t节假日停运';
  const second = '西线\r\n仅周末改道';
  const correction = '更正：本周不执行。';
  const record = source([first, second, correction].join('\n'));
  const needs = ['东线', '西线', '西线周末'].map((question) => ({ question }));
  let calls = 0, repaired = false;
  const review = windowReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      calls++;
      const current = JSON.parse(messages[1].content.split('\n')[1]).needs;
      if (current.length > 1) throw new Error('Report context exhausted');
      const east = current[0].question === '东线';
      if (east && !repaired) {
        repaired = true;
        return { reviewed: [{ index: 1, relevance: 'decisive', quote: correction }], priority: [] };
      }
      return { reviewed: [{ index: 1, relevance: 'decisive', quote: east ? first : second }], priority: [1] };
    },
  }, '检查停运条件', (s) => s.content);
  for (const current of [record, structuredClone(record)]) {
    const result = await review([[current]], new Map(), { needs });
    assert.equal(calls, 6);
    assert.equal(result.readings, 3);
    assert.equal(result.examined, 1);
    assert.equal(result.decisiveQuotes.size, 1);
    assert.deepEqual(result.decisiveQuotes.get(current), new Set([correction, first, second]));
    result.decisiveQuotes.get(current).clear();
    assert.ok(result.decisive.has(current));
  }
});

test('one oversized condition cannot be shortened into an answerable version', async () => {
  const review = windowReviewer({
    modelId: 'gpt-4', generateObject() { assert.fail('oversized request reached the provider'); },
  }, '核对日期', (s) => s.content);
  await assert.rejects(review([[source('末尾更正。')]], new Map(), {
    needs: [{ question: '统计范围', missing: '按自然日逐日列出。'.repeat(12000) + '节假日除外。' }],
  }), /Report context exhausted/);
});

test('even when synthesis can hold the whole archive, each batch sees exact adjacent spans through EOF', async () => {
  const data = [
    '首表为试行版。\r\n',
    '北线分站记录，以下时间均为当地时间。\r\n'.repeat(1800),
    '从本页起改用始发时刻。\n',
    '每一车次均附独立台账。\n'.repeat(1800),
    '勘误：最后一班始发时刻已更正。🚆',
  ].join('');
  let seen = '', batches = 0;
  const modelId = 'gpt-6.2-sol';
  const reader = originalReader({
    modelId,
    generateObject({ messages }) {
      batches++;
      const rows = messages[1].content.split('\n').slice(2).map(JSON.parse);
      for (const row of rows) {
        assert.equal(row.start, seen.length);
        assert.equal(row.content, data.slice(row.start, row.end));
        seen += row.content;
      }
      return reviewedWindows(rows, (row) => row.content.includes('勘误') ? 'decisive' : true);
    },
  }, reportBudget(modelId, '核对时刻'), '核对时刻');
  const kept = await reader.select([[source(data)]]);
  assert.ok(batches > 1);
  assert.equal(seen, data);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].content, data);
  assert.equal(reader.omitted(), 0);
});

test('a decisive late correction survives earlier useful material with a small synthesis allowance', async () => {
  const data = Array.from({ length: 120 }, (_, i) =>
    source('站点' + i + '的观测记录。'.repeat(12)));
  data.push(source('最后的更正推翻了原先的结论。'));
  let seen = 0;
  const modelId = 'gpt-4o';
  const reader = originalReader({
    modelId,
    generateObject({ messages }) {
      const rows = messages[1].content.split('\n').slice(2).map(JSON.parse);
      seen += rows.length;
      return reviewedWindows(rows, (r) => r.content.includes('更正') ? 'decisive' : true);
    },
  }, { ...reportBudget(modelId, '查更正'), evidenceTokens: 2048 }, '查更正');
  const kept = await reader.select([data]);
  assert.equal(seen, data.length);
  assert.ok(reader.omitted() > 0);
  assert.equal(kept.at(-1).content, data.at(-1).content);
});

test('an untargeted long chapter continues through every requested child and reaches the public stream intact', async () => {
  const children = ['范围', '对照', '结论'];
  const required = {
    ...scope,
    headings: [
      { text: '封面', role: 'format', children: [] },
      { text: '正文', role: 'body', children },
    ],
  };
  const writing = intent().writing;
  const model = 'gpt-4o';
  const schedule = writingSchedule([['封面'], ['正文']], required, writing, model, true);
  assert.deepEqual(schedule.map((p) => p.blocks), [1, 3]);
  assert.equal(writingSchedule([['单章']], scope, writing, model, true)[0].blocks, 2);
  assert.equal(writingSchedule([['单章']], scope, { ...writing, concise: true }, model, true)[0].blocks, 1);
  const parts = children.map((name, i) =>
    (i === 0 ? '## 正文\n\n' : '') + '### ' + name + '\n\n' + name + '的实际判断[1]。');
  const full = await composeBlocks([], schedule[1].blocks, async (messages, n) => {
    assert.ok(messages.at(-1).content.includes(children[n - 1]));
    if (n > 1) assert.equal(messages.at(-2).content, parts.slice(0, n - 1).join('\n\n'));
    return parts[n - 1];
  }, undefined, schedule[1].children);
  async function* writer() {
    yield { contentChunk: full, additionalInfo: { reportReview: '完成' } };
  }
  const chunks = await Array.fromAsync(streamApprovedReport(writer()));
  assert.equal(chunks.map((c) => c.contentChunk).join(''), parts.join('\n\n'));
  assert.equal(chunks.at(-1).additionalInfo.reportReview, '完成');
  await assert.rejects(composeBlocks([], 2, async (_, n) => n === 1 ? parts[0] : ''),
    /Report generation incomplete/);
});
