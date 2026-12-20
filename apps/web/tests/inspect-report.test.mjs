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
    text = answer,
    treatment = 'analysis',
    interpretationLine = 3,
    argument,
    integration,
    grounding,
    old = false,
    finance,
    final = true,
    flags = [],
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
  const report = { sections: [section], ...(!old && { design }) };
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
    ...(grounding ? [['writer.start', { citationReview: true }]] : []),
    ['groups', { groups: [[section]] }],
    [
      'review',
      {
        facts: [
          {
            sectionIndex: 1,
            sourceIndex: 1,
            role: 'counter',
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
              ...grounding,
              chapterChecks: [
                {
                  line: 2,
                  argument,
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
          ['final_review', { issues: [] }],
          ['writer.end', { groupCount: 1, unresolved: [] }],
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
      .map(([name, data]) => JSON.stringify({ name: 'report.' + name, data }))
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
  assert.match(review.outline[0].interpretationText, /共同环境/);
  assert.match(md, /同期对照/);
  assert.doesNotMatch(md, /2026–2030|公司章节|悲观|目标价|附录 D/);
  assert.equal((await inspect(t, { old: true })).status, 0);
});

test('misplaced evidence, a missing chapter, descriptive prose or missing review fail closed', async (t) => {
  for (const [fixture, pattern] of [
    [{ text: answer.replace('7 页', '4 页') }, /页码/],
    [{ text: answer.replace(section, '新闻速递') }, /headings/],
    [{ treatment: 'descriptive_only' }, /分析/],
    [{ interpretationLine: 1 }, /分析/],
    [{ final: false }, /终审/],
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

test('the exact power outline or explicit profile retains the specialist checks', async (t) => {
  const original =
    '双向赋能：人工智能与中国电力市场深度研究报告\n# 强制完整目录\n## 执行摘要\n1.3 三情景预测\n# 写作强制规则';
  for (const fixture of [
    { prompt: original },
    { flags: ['--profile=ai-power'] },
  ]) {
    const { review, status, md } = await inspect(t, fixture);
    assert.equal(review.profile, 'ai-power');
    assert.equal(status, 1);
    assert.equal(review.scenariosBySection.length, 3);
    assert.match(md, /2026–2030/);
  }
  assert.equal(
    (await inspect(t, { prompt: 'AI 与电力' })).review.profile,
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
  const ok = await inspect(t, { prompt, finance });
  assert.equal(ok.status, 0);
  assert.match(ok.md, /金融研究复核/);
  for (const invalid of [
    undefined,
    { ...finance, quote: '另一个原始试验中的数据。' },
    { ...finance, page: 4 },
    { ...finance, verdict: 'correct' },
  ]) {
    const bad = await inspect(t, { prompt, finance: invalid });
    assert.equal(bad.status, 1);
    assert.match(bad.review.issues.join(' '), /金融/);
  }
});

test('incomplete runs expose the last stage, final compression and continuation counts without printing any inputs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vane-pipeline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'run.json'), JSON.stringify({ status: 'failed' }));
  const events = [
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
