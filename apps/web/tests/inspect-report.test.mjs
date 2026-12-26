import { fixtureBrief, finalReview, intent } from './research-fixtures.mjs';
import { inferenceScope } from '../src/lib/agents/search/reportInferenceScope.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

const script = fileURLToPath(
  new URL('../../../scripts/inspect-report.mjs', import.meta.url),
);
const monitor = fileURLToPath(
  new URL('../../../scripts/monitor-prose.mjs', import.meta.url),
);
const source = {
  content: '[PDF 第 7 页]\n同期空白样本也发生变化。',
  metadata: {
    title: '实验记录',
    url: 'https://example.org/study.pdf',
    evidenceType: 'excerpt',
  },
};
const section = '对照组为何重要';
const answer =
  '## ' +
  section +
  '\n同期空白样本也发生变化[1]（PDF 第 7 页）。\n因此无法排除共同环境造成的变化。';

async function inspect(
  t,
  {
    prompt = '对照实验，一段话',
    text = analysis.text,
    treatment = 'analysis',
    interpretationLine = 3,
    argument = analysis.argument,
    integration = null,
    grounding = {
      evidenceChecks: [
        {
          id: 1,
          line: 2,
          claim: '同期空白样本也发生变化',
          quote: '同期空白样本也发生变化。',
        },
      ],
      contrast: null,
    },
    financial = false,
    problems = [],
    old = false,
    falseResolution = false,
    finance,
    taskAnswers,
    final = true,
    flags = [],
    pipelineEvents = [],
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'vane-inspect-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const design = {
    question: '变化由干预引起吗？',
    scope: '同一批样本',
    method: 'empirical',
    chapters: [
      {
        question: '同期对照如何？',
        comparison: '未干预样本',
        alternative: '环境变化',
        evidence: '实测记录',
        query: '空白样本数据',
      },
    ],
  };
  const mandate = financial
    ? { kind: 'sector', cutoff: '2026-01-01', current: false }
    : null;
  const report = old
    ? { sections: [section] }
    : fixtureBrief(
        [source],
        {
          sections: [section],
          design,
          finance: mandate,
          questions: [
            {
              sectionIndex: 1,
              question: design.chapters[0].question,
              alternative: design.chapters[0].alternative,
              scope: design.scope,
              status: falseResolution ? 'verified' : 'partial',
              missing: falseResolution ? '' : '缺少相同环境下干预组的观测',
              impact: '不能排除环境变化',
              primary: true,
              rival: 'untested',
              next: 'none',
              priority: 'secondary',
              support: {
                sourceIndex: 1,
                quote: '同期空白样本也发生变化。',
                page: 7,
              },
              counter: [],
            },
          ],
        },
        { finance: mandate, writing: { concise: true } },
      );
  if (taskAnswers) {
    report.intent.requestScope.tasks = [
      { wording: '变化能否归因于干预', question: '能否归因于干预？' },
      { wording: '可替代的解释', question: '有哪些替代解释？' },
    ];
    report.taskSections = [1, 1];
    report.taskEvidence = [1, 2].map((taskIndex) => ({
      taskIndex,
      sourceIndex: 1,
      page: 7,
      quote: '同期空白样本也发生变化。',
      gap: '',
    }));
  }
  const reviews = inferenceScope([source], [])
    .select(text)
    .map(({ id, line, claim, evidence }) => ({
      id,
      line,
      claim,
      evidence,
      verdict: 'bounded',
      basis: '实测样本共同变化',
      alternative: '环境存在差异',
      test: '同一环境下复核',
    }));
  const synthesis = {
    answer: '归因待核',
    tension: '环境变化',
    chapters: [
      {
        sectionIndex: 1,
        finding: '同步变化',
        explanation: '共有环境',
        challenge: '样本不同',
        implication: '需交叉对照',
        sourceIndices: [1],
      },
    ],
  };
  const events = [
    ['plan', { plan: report }],
    [
      'search.end',
      { round: 1, name: 'web_search', results: [source.metadata] },
    ],
    ['research.end', { report }],
    [
      'writer.start',
      { brief: report, citationReview: true, inferenceReview: true },
    ],
    ['computations', { analysis: report.analysis }],
    ['inference', { pass: 1, reviews }],
    ['groups', { groups: [[section]] }],
    [
      'review',
      {
        facts: [
          {
            sectionIndex: 1,
            sourceIndex: 1,
            role: 'counter',
            counterTo: '这批样本的变化全部由干预引起。',
            quote: '同期空白样本也发生变化。',
            page: 7,
          },
        ],
        ...(!old && { synthesis }),
      },
    ],
    ['group.end', { group: 1, unresolved: [] }],
    ...(!old
      ? [
          [
            'editor',
            {
              pass: 1,
              integration,
              ...(taskAnswers && { taskAnswers }),
              ...grounding,
              rebuttalEvidence: [],
              chapterChecks: [
                {
                  line: 2,
                  argument,
                  counterChecks: argument
                    ? [
                        {
                          counterIndex: 1,
                          disposition: 'weakened',
                          line: 2,
                          quote: '同期空白样本也发生变化',
                          observation: '同期空白样本也发生变化',
                          reason: '环境波动也能改变测量结果',
                          effect: '无法把全部变化归因于干预',
                        },
                      ]
                    : [],
                  finance,
                  finding: '存在共同变化',
                  limitation: '因果未明',
                  treatment,
                  interpretationLine,
                  interpretation: '需要排除环境影响',
                },
              ],
              blockers: [],
              edits: [],
            },
          ],
        ]
      : []),
    ...(final
      ? [
          ['final_review', finalReview(text, [source], problems)],
          ['writer.end', { groupCount: 1, unresolved: [], comparisonCount: 0 }],
        ]
      : []),
  ];
  for (const [name, value] of Object.entries({
    'prompt.md': prompt,
    'answer.md': text,
    'sources.json': JSON.stringify([source]),
    'run.json': JSON.stringify({
      status: 'completed',
      sources: 1,
      characters: text.length,
    }),
    'events.jsonl': events
      .flatMap(([name, data]) => [
        ...(name === 'group.end' ? pipelineEvents : []),
        ['report.' + name, data],
      ])
      .map(([name, data]) => JSON.stringify({ name, data }))
      .join('\n'),
    'report.md': reportMarkdown(text, [source]),
  }))
    await writeFile(join(dir, name), value);
  const { status, stderr } = spawnSync(
    process.execPath,
    [script, dir, ...flags],
    { encoding: 'utf8' },
  );
  assert.ok(status === 0 || status === 1, stderr);
  const review = JSON.parse(await readFile(join(dir, 'review.json'), 'utf8'));
  const md = await readFile(join(dir, 'review.md'), 'utf8');
  return { status, review, md, dir };
}

test('a short topic is checked against its own plan, source pages and final editor lines', async (t) => {
  const { review, status, md } = await inspect(t);
  assert.deepEqual(review.issues, []);
  assert.equal(status, 0);
  assert.equal(review.profile, 'general');
  assert.deepEqual(review.outline[0].counterIds, [1]);
  assert.match(review.outline[0].interpretationText, /环境波动/);
  assert.match(md, /同期对照/);
  assert.doesNotMatch(md, /2026–2030|公司章节|悲观|目标价|附录 D/);
  assert.equal((await inspect(t, { old: true })).status, 1);
});

test('misplaced evidence, a missing chapter, descriptive prose or missing review fail closed', async (t) => {
  for (const [fixture, pattern] of [
    [{ text: answer.replace('7 页', '4 页') }, /页码/],
    [{ text: answer.replace(section, '新闻速递') }, /headings/],
    [{ treatment: 'descriptive_only' }, /分析/],
    [{ interpretationLine: 1 }, /分析/],
    [{ final: false }, /终审/],
    [{ falseResolution: true }, /原件和独立对照/],
    [{ text: answer.replace('[1]', '[99]') }, /越界/],
  ]) {
    const { status, review } = await inspect(t, fixture);
    assert.equal(status, 1);
    assert.match(review.issues.join(' '), pattern);
  }
});

const analysis = {
  prompt: '根据对照实验判断变化能否归因于干预，并讨论可替代的解释。',
  text: [
    '## ' + section,
    '同期空白样本也发生变化[1]（PDF 第 7 页）。',
    '无法把全部变化归因于干预。即使不施加干预，环境波动也能改变测量结果。',
    '若控制环境后两组仍有稳定差异，才有理由重新评估干预的独立作用。',
  ].join('\n'),
  argument: {
    judgment: '无法把全部变化归因于干预',
    reason: '即使不施加干预，环境波动也能改变测量结果',
    challenge: '若控制环境后两组仍有稳定差异',
  },
  integration: null,
};

test('trace replay rejects overlapping answer spans in the last editor decision', async (t) => {
  const taskAnswers = ['无法把全部变化归因于干预', '全部变化归因于干预'].map(
    (quote, i) => ({
      taskIndex: i + 1,
      outcome: 'answered',
      answer: { line: 3, quote },
      basis: { line: 2, quote: '同期空白样本也发生变化' },
    }),
  );
  const { status, review } = await inspect(t, { ...analysis, taskAnswers });
  assert.equal(status, 1);
  assert.equal(review.trace.requested.status, 'failed');
  assert.match(review.issues.join(' '), /逐项定位用户要求的答案/);
});

test('grounding replay checks the cited sentence against its own source and rejects a missing verification record', async (t) => {
  const checks = [
    {
      id: 1,
      line: 2,
      claim: '同期空白样本也发生变化',
      quote: '同期空白样本也发生变化。',
    },
  ];
  const good = await inspect(t, {
    ...analysis,
    grounding: { evidenceChecks: checks, contrast: null },
  });
  assert.equal(good.status, 0, good.review.issues.join(' '));
  assert.match(good.md, /主张原句摘录/);
  assert.equal(good.review.trace.grounding.status, 'verified');
  const extra = await inspect(t, {
    ...analysis,
    problems: ['9123万元'],
    text: analysis.text + '\n企业营业收入为9123万元 [1]（PDF 第 7 页）。',
    grounding: { evidenceChecks: checks, contrast: null },
  });
  assert.equal(extra.status, 1);
  assert.deepEqual(extra.review.trace.grounding.numericIssues, ['9123万元']);
  assert.match(extra.md, /待核项目包括 `9123万元`/);
  for (const grounding of [
    {},
    { evidenceChecks: [] },
    { evidenceChecks: [{ ...checks[0], quote: '同期实验组也发生变化。' }] },
    { evidenceChecks: [{ ...checks[0], claim: '环境波动也能改变测量结果' }] },
  ]) {
    const bad = await inspect(t, { ...analysis, grounding });
    assert.equal(bad.status, 1);
    assert.equal(bad.review.trace.grounding.status, 'failed');
  }
});

test('review and monitor verify excerpts in the published prose and detect a changed manuscript', async (t) => {
  const { status, review, md, dir } = await inspect(t, analysis);
  assert.equal(status, 0, review.issues.join(' '));
  assert.equal(review.trace.prose.status, 'verified');
  assert.match(md, /判断第 3 行，理由第 3 行，边界第 4 行/);
  function run(expected) {
    const out = spawnSync(process.execPath, [monitor, '--json', dir], {
      encoding: 'utf8',
    });
    assert.equal(out.status, expected, out.stderr);
    return JSON.parse(out.stdout);
  }
  const before = run(0);
  assert.equal(before.ok, true);
  assert.equal(before.totals.verified, 1);
  assert.equal(before.totals.analyzed, 1);

  // Keep length, citations and export consistent. Leave the cached pass stale.
  const changed = analysis.text.replace('环境波动', '仪器偏差');
  assert.equal(changed.length, analysis.text.length);
  await writeFile(join(dir, 'answer.md'), changed);
  await writeFile(join(dir, 'report.md'), reportMarkdown(changed, [source]));
  const after = run(1);
  assert.equal(after.ok, false);
  assert.equal(after.totals.failed, 1);
  assert.ok(after.totals.proseIssues > 0);
});

test('an editor note or a fabricated counterexample cannot replace an excerpt from the manuscript', async (t) => {
  for (const change of [
    { reason: '需要排除环境影响' },
    { challenge: '若独立复现实验得到相反结果' },
  ]) {
    const { status, review } = await inspect(t, {
      ...analysis,
      argument: { ...analysis.argument, ...change },
    });
    assert.equal(status, 1);
    assert.equal(review.trace.prose.status, 'failed');
    assert.equal(review.trace.prose.analyzed, 0);
    assert.ok(review.trace.prose.issues.length);
  }
});

test('only an explicit profile enables specialist checks', async (t) => {
  const original =
    '双向赋能：人工智能与中国电力市场深度研究报告\n# 强制完整目录\n## 执行摘要\n1.3 三情景预测\n# 写作强制规则';
  for (const fixture of [
    { prompt: original, flags: ['--profile=ai-power'] },
    { flags: ['--profile=ai-power'] },
  ]) {
    const { review, status, md } = await inspect(t, fixture);
    assert.equal(review.profile, 'ai-power');
    assert.equal(status, 1);
    assert.equal(review.scenariosBySection.length, 3);
    assert.match(md, /2026–2030/);
  }
  assert.equal(
    (await inspect(t, { prompt: original })).review.profile,
    'general',
  );
});

test('financial replay checks the final line against its native evidence even after a clean editor decision', async (t) => {
  const prompt = '行业研究，检查同期变化';
  const finance = {
    verdict: 'supported',
    quote: '同期空白样本也发生变化。',
    sourceIndex: 1,
    page: 7,
    basis: '同一批样本',
    reversal: '改用独立对照组',
  };
  const ok = await inspect(t, { prompt, financial: true, finance });
  assert.equal(ok.status, 0);
  assert.match(ok.md, /金融研究复核/);
  for (const invalid of [
    undefined,
    { ...finance, quote: '另一个原始试验中的数据。' },
    { ...finance, page: 4 },
    { ...finance, verdict: 'correct' },
  ]) {
    const bad = await inspect(t, { prompt, financial: true, finance: invalid });
    assert.equal(bad.status, 1);
    assert.match(bad.review.issues.join(' '), /金融/);
  }
});

test('incomplete runs expose the last stage, final compression and continuation counts without printing any inputs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vane-pipeline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'run.json'), JSON.stringify({ status: 'failed' }));
  const events = [
    [
      'research.intent',
      intent({
        customOutline: true,
        requestScope: {
          title: null,
          sectionCount: 3,
          headings: [{ text: '封面', role: 'format', children: [] }],
          tasks: [],
          challenges: [],
        },
      }),
    ],
    ['report.research.start', {}],
    [
      'report.plan',
      {
        plan: {
          sections: ['范围', '对照', '封面'],
          design: {
            chapters: [
              { query: 'Private topic' },
              { query: 'Private peer' },
              { query: '' },
            ],
          },
        },
      },
    ],
    [
      'report.search.start',
      { name: 'web_search', args: { queries: ['PRIVATE  TOPIC'] } },
    ],
    [
      'report.search.start',
      { name: 'uploads_search', args: { queries: ['Private peer'] } },
    ],
    ['report.queries', { queries: ['Private topic', 'PRIVATE  TOPIC'] }],
    ['report.evidence.budget', { reduced: [{}, {}] }],
    ['report.evidence.budget', { reduced: [{}] }],
    ['report.evidence', { selected: [{ metadata: { pdfPartial: true } }] }],
    ['report.draft.end', { truncated: true }],
    ['report.draft.end', { truncated: false, overlap: 50 }],
    ['report.audit', { rewrite: true, content: 'private draft' }],
    ['model.retry', {}],
    ['report.group.end', {}],
    ['report.editor.start', {}],
    ['run.failed', { error: 'private error' }],
  ];
  await writeFile(
    join(dir, 'events.jsonl'),
    events.map(([name, data]) => JSON.stringify({ name, data })).join('\n'),
  );
  const out = spawnSync(process.execPath, [monitor, '--json', dir], {
    encoding: 'utf8',
  });
  assert.equal(out.status, 1);
  assert.doesNotMatch(out.stdout, /private/i);
  const row = JSON.parse(out.stdout).runs[0];
  assert.equal(row.status, 'incomplete');
  assert.deepEqual(row.pipeline, {
    stage: '全文审稿',
    plannedChapters: 2,
    dispatchedChapters: 1,
    queries: 2,
    duplicateQueries: 1,
    draftResponses: 2,
    lengthStops: 1,
    continuationOverlaps: 1,
    rewrites: 1,
    groupsSaved: 1,
    modelRetries: 1,
    compressed: 1,
    partialDocuments: 1,
  });
});

test('a recovered draft stop is visible in review and monitor without failing publication', async (t) => {
  const pipelineEvents = [
    ['report.context.budget', { windowTokens: 512, maxOutput: 40 }],
    ['report.evidence.budget', { omittedWindows: 10 }],
    ['report.evidence.budget', { omittedWindows: 2 }],
    ['report.draft.start', { attempt: 1 }],
    ['model.request', { callId: 1, kind: 'stream' }],
    [
      'model.response',
      {
        callId: 1,
        kind: 'stream',
        response: { finishReason: 'length', content: 'private draft' },
        usage: { prompt_tokens: 90, completion_tokens: 40 },
      },
    ],
    ['report.draft.end', { attempt: 1, truncated: true }],
    ['report.draft.start', { attempt: 2 }],
    ['model.request', { callId: 2, kind: 'stream' }],
    [
      'model.response',
      {
        callId: 2,
        kind: 'stream',
        response: { finishReason: 'stop' },
        usage: { prompt_tokens: 110, completion_tokens: 5, total_tokens: 115 },
      },
    ],
    ['report.draft.end', { attempt: 2, truncated: false, overlap: 0 }],
    ['report.citations.positioned', { attempt: 2 }],
  ];
  const { review, status, md, dir } = await inspect(t, { pipelineEvents });
  assert.equal(status, 0);
  const p = review.trace.pipeline;
  assert.equal(p.model.length, 1);
  assert.equal(p.model.stop, 1);
  assert.equal(p.model.unanswered, 0);
  assert.equal(p.model.maxPromptTokens, 110);
  assert.equal(p.model.maxCompletionTokens, 40);
  assert.equal(p.model.maxTotalTokens, 130);
  assert.equal(p.lengthStops, 1);
  assert.equal(p.continuations, 1);
  assert.equal(p.continuationOverlaps, 0);
  assert.equal(p.citationsPositioned, 1);
  assert.equal(p.omittedWindows, 2);
  assert.match(md, /预估输出上限 40，预留输出 未记录/);
  assert.doesNotMatch(md, /undefined/);
  const out = spawnSync(process.execPath, [monitor, dir], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  for (const text of [md, out.stdout]) {
    assert.match(text, /正常停止 1 次.*触及输出上限 1 次/);
    assert.match(text, /省略 2 个窗口/);
    assert.match(text, /续写响应 1.*引文位置调整 1 次/);
    assert.doesNotMatch(text, /private/i);
  }
});

test('missing finish, pending requests, output limits and rejected checks stay separate and private', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vane-stops-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rejected = {
    stage: 'report.review',
    attempt: 1,
    feedback: 'private excerpt',
  };
  const events = [
    ['model.request', { callId: 1, kind: 'completion' }],
    ['model.response', { kind: 'vision', response: { status: 'ok' } }],
    [
      'model.response',
      {
        kind: 'research_tools',
        response: { additionalInfo: { finishReason: 'tool_calls' } },
      },
    ],
    [
      'model.error',
      {
        kind: 'stream',
        response: { finishReason: '' },
        error: 'private failure',
      },
    ],
    ['report.draft.error', { error: 'private failure' }],
    [
      'model.error',
      {
        kind: 'research_tools',
        response: { finishReason: 'max_output_tokens' },
      },
    ],
    [
      'model.error',
      { kind: 'completion', response: { finishReason: 'length' } },
    ],
    ['research.output_limit', rejected],
    ['research.invalid_output', rejected],
    [
      'research.invalid_output',
      { stage: 'private stage', feedback: 'private' },
    ],
    [
      'model.response',
      {
        response: { finishReason: 'private reason' },
        usage: { prompt_tokens: 'private' },
      },
    ],
    ['model.response', { response: { finishReason: 'stop' } }],
    [
      'research.invalid_output',
      { stage: 'report.quantities', feedback: 'private' },
    ],
    ['run.failed', { error: 'private error' }],
  ];
  await writeFile(join(dir, 'run.json'), JSON.stringify({ status: 'failed' }));
  await writeFile(
    join(dir, 'events.jsonl'),
    events.map(([name, data]) => JSON.stringify({ name, data })).join('\n'),
  );
  const check = (...args) => {
    const out = spawnSync(process.execPath, [monitor, dir, ...args], {
      encoding: 'utf8',
    });
    assert.equal(out.status, 1, out.stderr);
    assert.doesNotMatch(out.stdout + out.stderr, /private/i);
    return out.stdout;
  };
  const p = JSON.parse(check('--json')).runs[0].pipeline;
  assert.equal(p.stage, '数量核验');
  assert.equal(p.draftFailures, 1);
  assert.deepEqual(p.model, {
    stop: 1,
    toolCalls: 1,
    length: 2,
    missing: 1,
    other: 1,
    errors: 3,
    unanswered: 1,
  });
  assert.deepEqual(p.outputLimits, { 'report.review': 1 });
  assert.deepEqual(p.invalidOutputs, { other: 1, 'report.quantities': 1 });
  const text = check();
  assert.match(text, /缺少终止原因 1 次.*尚无结果 1 次/);
  assert.match(text, /结构化输出达到上限.*写前分析 1 次/);
  assert.match(text, /结构化核验未通过.*数量核验 1 次/);
});
