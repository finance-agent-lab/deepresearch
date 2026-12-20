import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

const question = 'working hours delivery performance study';
const references = Array.from(
  { length: 50 },
  (_, i) =>
    'Reference ' +
    i +
    ' on working hours, delivery performance and study design.',
).join('\n');
const result =
  'Results: Throughput rose 45% for small tasks. ' +
  'Stable teams completed the same number of larger work items. '.repeat(12) +
  'The apparent improvement disappeared after harmonizing definitions.';
const paper = [
  'A study of work design',
  'First author',
  'University affiliation',
  'Second author',
  'Research institute',
  'Abstract',
  'Context: Existing measures are sensitive to changes in task size.',
  'Problem: ' + 'Earlier windows were short. '.repeat(10),
  result,
  'Contributions: ' + 'A longitudinal comparison. '.repeat(12),
  'Index Terms:',
  'working hours, delivery performance, study design',
  'I Introduction',
  references,
].join('\n');

test('a structured abstract after affiliations retains its findings with original web positions', () => {
  const selected = selectExcerpt(paper, question, 2000);
  assert.ok(selected.length <= 2000);
  assert.ok(selected.includes('[网页 第 6 段]\nAbstract\nContext:'));
  assert.ok(selected.includes('[网页 第 9 段]\n' + result));
  assert.equal(selected.split(result).length, 2);
  assert.ok(selected.includes('Contributions:'));
});

test('when the full abstract does not fit, retain the complete result with its caveat', () => {
  const selected = selectExcerpt(paper, question, 1000);
  assert.ok(selected.length <= 1000);
  assert.ok(selected.includes('[网页 第 9 段]\n' + result));
  assert.doesNotMatch(selected, /Reference \d+ on working hours/);
  const separate = paper.replace('Results: ', 'Results\n');
  assert.ok(
    selectExcerpt(separate, question, 1000).includes(
      '[网页 第 9 段]\n' + result.replace('Results: ', 'Results\n'),
    ),
  );
});

test('unstructured summaries and blank-separated Chinese result sections keep their boundaries', () => {
  const body =
    'We compared two cohorts. '.repeat(24) + 'No difference was found.';
  const summary = selectExcerpt(
    'Abstract\r\n' + body + '\r\n\r\nReferences\r\n' + references,
    question,
    950,
  );
  assert.ok(summary.includes('Abstract'));
  assert.ok(summary.includes('No difference was found.'));
  const chinese =
    '标题\n作者\n摘要\n目的：比较两种排班。\n\n方法：同岗位前后对照。\n\n结果：订单交付没有明显增加。\n结论：未测量客户满意度。\n关键词：工时。';
  const selected = selectExcerpt(chinese + '\n' + references, question, 175);
  assert.match(selected, /\[网页 第 3 段\]\n摘要/);
  assert.match(selected, /\[网页 第 8 段\]\n结果：订单交付没有明显增加。/);
  assert.match(selected, /结论：未测量客户满意度。/);
});

test('a result label outside a visible abstract gets no preferential ranking', () => {
  for (const prefix of [
    'Article title',
    'References\nAbstract',
    'Abstract\nShort summary.\nKeywords: engineering',
    'Abstract\nShort summary.\nI Introduction',
    'Abstract\nShort summary.\nReferences',
    'Abstract\nShort summary.\n\nUnrelated body',
    '[PDF 第 4 页]\nAbstract',
    '[视觉识别 待核]\nAbstract',
  ]) {
    const selected = selectExcerpt(
      prefix + '\n' + result + '\n' + references,
      question,
      1000,
    );
    assert.ok(!selected.includes('Results: Throughput rose'), prefix);
    assert.match(selected, /Reference \d+ on working hours/);
  }
});

test('method evidence complements the whole structured abstract within the same budget', () => {
  const method = [
    'II Methods',
    'II-A Participants',
    '36 participants were enrolled.',
    'II-B Intervention',
    'We assigned participants to 3 weeks of tutoring. After a break, the group received 2 more weeks.',
    'Students were eligible only if a guardian consented.',
    'III Results',
    'An unrelated trial recruited 95 teachers.',
    'IV Threats to Validity',
    'Scores do not directly measure long-term recall.',
    'The pupils had other classes. Homework time was not recorded.',
    'The protocols are described in detail elsewhere. '.repeat(9) +
      'The absence of a control group prevents causal inference. ' +
      'The supplementary file contains additional details. '.repeat(9),
    'V References',
    references,
  ];
  const article = paper.split('\n').slice(0, 13).concat(method).join('\n');
  const selected = selectExcerpt(article, question, 2550);
  assert.ok(selected.length <= 2550);
  assert.ok(selected.includes(result));
  assert.ok(selected.includes('Contributions:'));
  for (const i of [2, 4, 5, 9, 10]) {
    assert.ok(
      selected.includes('[网页 第 ' + (i + 14) + ' 段]\n' + method[i]),
      method[i],
    );
  }
  assert.match(
    selected,
    /\[网页 第 25 段\]\n[^\n]*absence of a control group prevents causal inference\./,
  );
  assert.doesNotMatch(selected, /95 teachers/);
  assert.equal(selected.split('absence of a control group').length, 2);
  const small = selectExcerpt(article, question, 1000);
  assert.ok(small.length <= 1000);
  assert.ok(small.includes(result));
});

test('Chinese methods and limitations stay attributable to their original paragraphs', () => {
  const article = [
    '标题',
    '摘要',
    '结果：单次成绩提高，但长期变化不明。',
    '关键词：学校',
    '研究对象',
    '纳入两所学校的80名学生。',
    '干预措施',
    '自愿参加，前提是家长同意。',
    '研究局限性',
    '未记录课外辅导时长。无法排除其影响。',
    '参考文献',
    references,
  ].join('\n');
  const selected = selectExcerpt(article, question, 190);
  assert.ok(selected.length <= 190);
  assert.ok(selected.includes('结果：单次成绩提高，但长期变化不明。'));
  assert.ok(selected.includes('[网页 第 6 段]\n纳入两所学校的80名学生。'));
  assert.ok(selected.includes('[网页 第 8 段]\n自愿参加，前提是家长同意。'));
  assert.ok(
    selected.includes('[网页 第 10 段]\n未记录课外辅导时长。无法排除其影响。'),
  );
});

test('method-like statements outside the paper or in related work do not outrank relevant content', () => {
  for (const prefix of [
    'Title\nMethods',
    'Abstract\nA short abstract.\nKeywords: education\nReferences\nMethods',
    'Abstract\nA short abstract.\nI Introduction\nMethods\nIII Related Work',
    'Abstract\nA short abstract.\nI Introduction\n[视觉识别 待核]\nMethods',
    'Abstract\nA short abstract.\nI Introduction\n[PDF 第 2 页]\nMethods',
  ]) {
    const selected = selectExcerpt(
      prefix +
        '\nA prior trial recruited 38 students.\n' +
        'Extra context. '.repeat(33) +
        '\n' +
        references,
      question,
      700,
    );
    assert.doesNotMatch(selected, /38 students/, prefix);
    assert.match(selected, /Reference \d+ on working hours/, prefix);
  }
});
