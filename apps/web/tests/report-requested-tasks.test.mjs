import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedAgenda, intent, unresolved } from './research-fixtures.mjs';
import { reviewAgenda } from '../src/lib/agents/search/reportAgendaReview.ts';
import { intentIssue } from '../src/lib/agents/search/reportIntent.ts';
import { composeBlocks } from '../src/lib/agents/search/reportBlocks.ts';
import {
  applyTaskEvidence,
  assignedTasks,
  taskAnswerIssue,
  taskEvidenceIssue,
  taskRecordIssue,
} from '../src/lib/agents/search/reportTasks.ts';

const wording = '分别列出河东和河西的工作日末班车时间';
const request = '只按时刻表，在目录后的运行一章中' + wording + '。';
const sections = ['目录', '运行'];
const scope = {
  title: null,
  sectionCount: 2,
  headings: [
    { text: sections[0], role: 'format', children: [] },
    { text: sections[1], role: 'body', children: [] },
  ],
  tasks: ['河东', '河西'].map((s) => ({
    wording, question: s + '站工作日末班车是几点？',
  })),
  challenges: [],
};
const decision = intent({ customOutline: true, requestScope: scope });
const tasks = assignedTasks(scope, sections, [2, 2]);
const quote = '河东站工作日末班为二十二时。';
const sources = [{
  content: quote,
  metadata: { evidenceType: 'excerpt', url: 'https://rail.example/hours' },
}];
const gap = '缺河西站工作日末班时间，无法判断两站谁更晚。';
const rows = [
  { taskIndex: 1, sourceIndex: 1, page: 0, quote, gap: '' },
  { taskIndex: 2, sourceIndex: 0, page: 0, quote: '', gap },
];

test('one user phrase may require separate findings, but inactive turns cannot add tasks', () => {
  assert.equal(intentIssue(decision, request, []), undefined);
  const old = '还要估算换乘时间';
  const withOld = {
    ...decision,
    requestScope: {
      ...scope, tasks: [...scope.tasks, { wording: old, question: '换乘要多久？' }],
    },
  };
  assert.ok(intentIssue(withOld, request, [old]));
  assert.equal(intentIssue({ ...withOld, firstRelevantTurn: 1 }, request, [old]), undefined);
  assert.ok(intentIssue({
    ...decision, requestScope: { ...scope, tasks: [scope.tasks[0], scope.tasks[0]] },
  }, request, []));
  assert.throws(() => assignedTasks(scope, sections, [2]));
  assert.throws(() => assignedTasks(scope, sections, [2, 1]));
});

test('the agenda reviewer can reject a missing second subject even in one chapter', async () => {
  let approved;
  const input = {
    followUp: request, chatHistory: [],
    config: { llm: {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        assert.deepEqual(JSON.parse(messages[1].content).tasks, scope.tasks);
        const review = approvedAgenda(messages);
        review.taskChecks[1] = { requestIndex: 2, sectionIndex: 0, childIndex: 0, issue: '漏查河西' };
        return review;
      },
    } },
  };
  const result = await reviewAgenda(input, decision, sections, { question: '河东几点？' },
    (ids) => { approved = ids; });
  assert.match(result, /漏查河西/);
  assert.equal(approved, undefined);
});

test('a missing late item keeps the parent open even with a verified first observation', () => {
  const parent = unresolved(2);
  assert.equal(taskEvidenceIssue(tasks, rows, sources, [parent]), undefined);
  assert.ok(taskRecordIssue(tasks, rows, sources, [{ ...parent, missing: '只列出另一项的缺口' }]));
  assert.equal(taskRecordIssue(tasks, rows, sources, [{ ...parent, missing: gap }]), undefined);
  for (const change of [{ status: 'verified' }, { next: 'none', priority: 'secondary' }])
    assert.ok(taskEvidenceIssue(tasks, rows, sources, [{ ...parent, ...change }]));
  assert.ok(taskEvidenceIssue(tasks, rows.slice(0, 1), sources));
  assert.ok(taskEvidenceIssue(tasks, [rows[0], rows[0]], sources));
  assert.ok(taskEvidenceIssue(tasks, [{ ...rows[0], quote: '其他车站在本线路停运。' }, rows[1]], sources));
  assert.ok(taskEvidenceIssue(tasks, rows, [{
    ...sources[0], metadata: { ...sources[0].metadata, unverified: true },
  }]));
  const coverage = [{ gap: '' }, { gap: '限工作日。' }];
  const passages = applyTaskEvidence(tasks, rows, coverage, sources);
  assert.equal(passages.length, 1);
  assert.equal(passages[0].sectionIndex, 2);
  assert.equal(passages[0].quote, quote);
  assert.deepEqual(coverage, [{ gap: '' }, { gap: '限工作日。 ' + gap }]);
});

test('a repeated record is pinned to the requested physical page after reselection', () => {
  const pdf = [{
    ...sources[0],
    content: '[PDF 第 1 页]\n' + quote + '\n[PDF 第 18 页]\n' + quote,
  }];
  assert.ok(taskEvidenceIssue(tasks, rows, pdf));
  const located = [{ ...rows[0], page: 18 }, rows[1]];
  const found = applyTaskEvidence(tasks, located, [{ gap: '' }, { gap: '' }], pdf);
  assert.equal(found[0].page, 18);
  assert.ok(taskEvidenceIssue(tasks, [{ ...rows[0], page: 8 }, rows[1]], pdf));
});

const east = '河东站工作日末班为二十二时';
const west = '河西站的时间未能确认';
const missing = '该站时刻表缺失';
const prose = east + '[1]。' + west + '，' + missing + '。';
const manuscript = '## 目录\n' + east + '[1]。\n## 运行\n' + prose;
const at = (quote, line = 4) => ({ line, quote });
const answers = [
  { taskIndex: 1, outcome: 'answered', answer: at(east), basis: at('末班为二十二时') },
  { taskIndex: 2, outcome: 'limited', answer: at(west), basis: at(missing) },
];

test('a cited sentence does not cover its uncited neighbour, a heading or a protected insert', () => {
  const check = (a, b) =>
    taskAnswerIssue(manuscript, sections, tasks, [{ ...answers[0], ...a }, { ...answers[1], ...b }], []);
  assert.equal(check({}, {}), undefined);
  assert.ok(check({ basis: at(east, 2) }, {}));
  assert.ok(check({ basis: at('运行', 3) }, {}));
  assert.ok(check({ basis: at('1') }, {}));
  assert.ok(check({ basis: at(west) }, {}));
  assert.ok(check({}, { answer: at(east + '[1]') }));
  assert.ok(check({}, { basis: at(west) }));
  assert.ok(taskAnswerIssue(manuscript, sections, tasks, answers, [prose]));
  assert.ok(taskAnswerIssue(manuscript, sections, tasks, answers.slice(0, 1), []));
  assert.ok(taskAnswerIssue(manuscript.replace(prose, '~~~\n' + prose + '\n~~~'),
    sections, tasks, answers.map((a) => ({
      ...a, answer: at(a.answer.quote, 5), basis: at(a.basis.quote, 5),
    })), []));
});

test('one finding cannot be assigned twice via nested or crossing answer spans', () => {
  for (const [first, second] of [
    [east, '工作日末班为二十二时'],
    ['工作日末班为二十二时', east],
    ['河东站工作日末班', '末班为二十二时'],
    [east + '[1]', '站工作日末班为二十二时[1]'],
  ]) {
    const rows = [
      { ...answers[0], answer: at(first) },
      { ...answers[0], taskIndex: 2, answer: at(second) },
    ];
    assert.match(taskAnswerIssue(manuscript, sections, tasks, rows, []), /overlapping/);
  }
  for (const second of [
    { answer: at(west + '，' + missing), basis: at(missing) },
    { answer: at(west), basis: at('时间未能确认，' + missing) },
  ]) {
    assert.match(
      taskAnswerIssue(manuscript, sections, tasks, [
        answers[0],
        { ...answers[1], ...second },
      ], []),
      /separately/,
    );
  }
});

test('a trimmed basis cannot borrow the same number from a different sentence', () => {
  const first = '河东站末班为 22 时';
  const second = '河西站末班为22时';
  const body = manuscript.replace(prose, first + '。' + second + '[1]（PDF 第 8 页）。');
  const rows = [
    { ...answers[0], answer: at(first), basis: at(' 22') },
    { ...answers[0], taskIndex: 2, answer: at(second), basis: at('22时') },
  ];
  assert.match(taskAnswerIssue(body, sections, tasks, rows, []), /cited basis for task 1/);
  const cited = body.replace(first, first + '[2]');
  assert.equal(taskAnswerIssue(cited, sections, tasks, rows, []), undefined);
});

test('distinct answers may share a single cited basis on a shared line', () => {
  const second = '河西站工作日末班为二十三时';
  const body = manuscript.replace(prose, east + '，' + second + '[1]。');
  const basis = at(east + '，' + second);
  const rows = [
    { ...answers[0], basis },
    { ...answers[0], taskIndex: 2, answer: at(second), basis },
  ];
  assert.equal(taskAnswerIssue(body, sections, tasks, rows, []), undefined);
  for (const field of ['answer', 'basis']) {
    const ambiguous = { ...rows[1], [field]: at('工作日末班为') };
    assert.ok(taskAnswerIssue(body, sections, tasks, [rows[0], ambiguous], []));
  }
});

test('page numbers and citation labels cannot stand in for a missing observation', () => {
  const body = manuscript.replace(prose, east + '[1]（PDF 第 18 页）。' + west + '。');
  for (const quote of ['18', 'PDF 第 18 页', '[1]（PDF 第 18 页）']) {
    const rows = [answers[0], { ...answers[1], basis: at(quote) }];
    assert.ok(taskAnswerIssue(body, sections, tasks, rows, []));
  }
});

test('the agenda routes questions by meaning when the user orders headings differently', async () => {
  const children = ['河西站', '河东站'];
  const nested = structuredClone(scope);
  nested.headings[1].children = children;
  const input = {
    followUp: request, chatHistory: [],
    config: { llm: {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        const review = approvedAgenda(messages);
        review.taskChecks[0].childIndex = 2;
        review.taskChecks[1].childIndex = 1;
        return review;
      },
    } },
  };
  let mapping;
  const issue = await reviewAgenda(input, { ...decision, requestScope: nested }, sections,
    { question: '末班车时间' }, (ids, childIds) => {
      mapping = assignedTasks(nested, sections, ids, childIds);
    });
  assert.equal(issue, undefined);
  assert.deepEqual(mapping.map((t) => t.childIndex), [2, 1]);
  assert.throws(() => assignedTasks(nested, sections, [2, 2]));
  assert.throws(() => assignedTasks(nested, sections, [2, 2], [1, 3]));
  const parts = ['## 运行\n### 河西站\n核实河西末班。', '再查河西站。', '### 河东站\n核实河东末班。', '对照两站。'];
  const report = await composeBlocks([], 4, async (messages, n) => {
    const id = [2, 0, 1, 3][n - 1];
    const instruction = messages.at(-1).content;
    if (id) assert.ok(instruction.includes('taskIndex values [' + id + ']'));
    else assert.doesNotMatch(instruction, /taskIndex values/);
    return parts[n - 1];
  }, undefined, children, [1, 2, 3], [...mapping.map((t) => t.childIndex), 0]);
  assert.equal(report, parts.join('\n\n'));
});

test('answers follow the assigned child while their basis may appear elsewhere in that chapter', () => {
  const nested = structuredClone(scope);
  nested.headings[1].children = ['河西站', '河东站'];
  const mapping = assignedTasks(nested, sections, [2, 2], [2, 1]);
  const lines = [
    '## 目录', '## 运行', '### 资料说明', east + '[1]。' + missing + '。',
    '### 河西站', west + '。', '### **河东站**', '#### 工作日', east + '。',
    '### 其他车次', east + '。',
  ];
  const located = [
    { ...answers[0], answer: at(east, 9), basis: at(east, 4) },
    { ...answers[1], answer: at(west, 6), basis: at(missing, 4) },
  ];
  const body = lines.join('\n');
  const check = (rows, assignment = mapping) =>
    taskAnswerIssue(body, sections, assignment, rows, [], nested);
  assert.equal(check(located), undefined);
  assert.ok(taskAnswerIssue(body, sections, mapping, located, []));
  assert.match(check(located, assignedTasks(nested, sections, [2, 2], [1, 2])),
    /task 1 under required child heading 1/);
  assert.match(check(located, assignedTasks(nested, sections, [2, 2], [2, 2])),
    /task 2 under required child heading 2/);
  for (const n of [4, 11]) {
    const elsewhere = [{ ...located[0], answer: at(east, n) }, located[1]];
    assert.match(check(elsewhere), /task 1 under required child heading 2/);
    assert.equal(check(elsewhere, assignedTasks(nested, sections, [2, 2], [0, 1])), undefined);
  }
});

test('fenced headings cannot open, close or advance a required child', () => {
  const nested = structuredClone(scope);
  nested.headings[1].children = ['河东站', '河西站'];
  const mapping = assignedTasks(nested, sections, [2, 2], [1, 2]);
  const body = [
    '## 目录', '## 运行', '### 河东站', '~~~text', '### 河西站', '## 目录',
    '~~~', prose, '### 河西站', west + '，' + missing + '。',
  ].join('\n');
  const first = { ...answers[0], answer: at(east, 8), basis: at(east, 8) };
  const check = (n) => taskAnswerIssue(body, sections, mapping, [
    first, { ...answers[1], answer: at(west, n), basis: at(missing, 10) },
  ], [], nested);
  assert.equal(check(10), undefined);
  assert.match(check(8), /task 2 under required child heading 2/);
});

test('identical child names in different chapters have independent positions', () => {
  const names = ['河东站', '河西站'];
  const nested = {
    ...scope,
    headings: [
      { text: names[0], role: 'body', children: ['末班车'] },
      { text: names[1], role: 'body', children: ['运行情况', '末班车'] },
    ],
  };
  const mapping = assignedTasks(nested, names, [1, 2], [1, 2]);
  const body = [
    '## 河东站', '### 末班车', prose, '## 河西站',
    '### 运行情况', west + '。', '#### 末班车', west + '，' + missing + '。',
  ].join('\n');
  const check = (n) => taskAnswerIssue(body, names, mapping, [
    { ...answers[0], answer: at(east, 3), basis: at(east, 3) },
    { ...answers[1], answer: at(west, n), basis: at(missing, 8) },
  ], [], nested);
  assert.equal(check(8), undefined);
  assert.ok(check(3));
  assert.match(check(6), /task 2 under required child heading 2/);
});

test('the second block gets its task as well as the full preceding answer', async () => {
  const first = '## 运行\n' + east + '[1]。';
  const last = west + '，' + missing + '。';
  const report = await composeBlocks([], 2, async (messages, index) => {
    assert.ok(messages.at(-1).content.includes('taskIndex values [' + index + ']'));
    if (index === 2) assert.deepEqual(messages[0], { role: 'assistant', content: first });
    return index === 1 ? first : last;
  }, undefined, [], tasks.map((t) => t.taskIndex));
  assert.equal(report, first + '\n\n' + last);
});
