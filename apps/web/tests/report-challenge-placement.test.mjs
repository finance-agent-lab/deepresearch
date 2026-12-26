import assert from 'node:assert/strict';
import test from 'node:test';
import { challengeEvidencePlan } from '../src/lib/agents/search/reportChallengeEvidence.ts';
import { assignedTasks } from '../src/lib/agents/search/reportTasks.ts';

const sections = ['目录', '试验', '复核'];
const scope = {
  title: null,
  sectionCount: 3,
  headings: [
    { text: '目录', role: 'format', children: [] },
    { text: '试验', role: 'body', children: ['平行对照', '测量误差'] },
    { text: '复核', role: 'supplement', children: ['平行对照'] },
  ],
  tasks: [],
  challenges: [
    { wording: '误差能否推翻结论', target: null, interpretations: ['有变化', '变化来自干预'] },
    { wording: '核实试验范围', target: '所有样本都改善', interpretations: [] },
    { wording: '解释复核的局限', target: null, interpretations: [] },
  ],
};
const assignment = [2, 2, 3];
const children = [2, 0, 1];
const plan = challengeEvidencePlan(scope, sections, assignment, children);

test('challenge and task assignments validate the same chapter and child coordinates', () => {
  const withTasks = {
    ...scope,
    tasks: scope.challenges.map(({ wording }) => ({ wording, question: wording })),
  };
  const tasks = assignedTasks(withTasks, sections, assignment, children);
  const coordinates = ({ sectionIndex, childIndex }) => [sectionIndex, childIndex];
  assert.deepEqual(plan.requests.map(coordinates), tasks.map(coordinates));
  assert.deepEqual(plan.requests.map((r) => r.requestIndex), [1, 2, 3]);
  for (const [chapters, subsections] of [
    [undefined, children],
    [[2, 2], children],
    [[1, 2, 3], [0, 0, 1]],
    [[4, 2, 3], children],
    [assignment, undefined],
    [assignment, [2, 0]],
    [assignment, [2, 0, 2]],
    [assignment, [2, -1, 1]],
    [assignment, [1.5, 0, 1]],
    [assignment, new Array(3)],
  ]) {
    assert.throws(() => challengeEvidencePlan(scope, sections, chapters, subsections));
    assert.throws(() => assignedTasks(withTasks, sections, chapters, subsections));
  }
  const empty = challengeEvidencePlan({ ...scope, challenges: [] }, sections);
  assert.equal(empty.placementIssue('', undefined, []), undefined);
});

const lines = [
  '# 比较研究',
  '## 目录',
  '本报告的两部分。',
  '## 试验',
  '部分样本未改善。',
  '### 平行对照',
  '对照组同时改善。',
  '### **测量误差**',
  '若仅判断有无变化，重新校准后仍可观察到差异。',
  '#### 归因条件',
  '若判断变化是否来自干预，测量误差尚不能排除。',
  '~~~markdown',
  '## 复核',
  '代码示例中的结论。',
  '~~~',
  '\\[x=y\\]',
  '`代码行`',
  '自动插入的测量结果。',
  '### 补充分析',
  '这里已离开前一个小节。',
  '## 复核',
  '### 平行对照',
  '复核记录没有指明待检验的命题。',
  '## 未分配章节',
  '其他范围的结论。',
];
const text = lines.join('\n');
const row = (requestIndex, ...positions) => ({
  requestIndex,
  answers: positions.map((line) => ({ line })),
});
const checks = [row(1, 9, 11), row(2, 5), row(3, 23)];

test('every interpretation belongs to the assigned child, including during replay', () => {
  assert.equal(plan.placementIssue(text, checks, []), undefined);
  const replay = checks.map((check) => ({
    ...check,
    verification: { id: check.requestIndex, verdict: 'matched' },
  }));
  assert.equal(plan.placementIssue(text, replay, []), undefined);
  for (const line of [5, 7, 20, 23, 25]) {
    const misplaced = [{ ...replay[0], ...row(1, 9, line) }, ...replay.slice(1)];
    assert.match(plan.placementIssue(text, misplaced, []), /challenge 1.*heading 2/);
  }
  assert.ok(plan.placementIssue(text, [...checks.slice(0, 2), row(3, 7)], []));
  assert.ok(plan.placementIssue(text, [checks[1], checks[0], checks[2]], []));
});

test('headings, protected insertions and fully masked lines cannot supply answers', () => {
  for (const line of [1, 2, 4, 8, 10, 12, 13, 14, 15, 16, 17, 18, 0, 9.5, 26]) {
    const located = [row(1, line, 11), ...checks.slice(1)];
    assert.ok(plan.placementIssue(text, located, [lines[17]]), 'line ' + line);
  }
  assert.ok(plan.placementIssue(text, checks, [lines.slice(8, 11).join('\n')]));
  assert.equal(plan.placementIssue(text, checks, [lines[17]]), undefined);
});

test('zero and absent child indices allow the entire assigned chapter only', () => {
  for (const line of [5, 7, 9, 11, 20])
    assert.equal(
      plan.placementIssue(text, [checks[0], row(2, line), checks[2]], []),
      undefined,
    );
  const flat = {
    ...scope,
    headings: scope.headings.map((h) => ({ ...h, children: [] })),
  };
  assert.throws(() => challengeEvidencePlan(flat, sections, assignment, [0, 0, 0]));
  const chapterOnly = challengeEvidencePlan(flat, sections, assignment);
  assert.ok(chapterOnly.requests.every((r) => !('childIndex' in r)));
  assert.equal(chapterOnly.placementIssue(text, checks, []), undefined);
  for (const line of [3, 23, 25]) {
    const wrong = [checks[0], row(2, line), checks[2]];
    assert.ok(plan.placementIssue(text, wrong, []));
    assert.ok(chapterOnly.placementIssue(text, wrong, []));
  }
});
