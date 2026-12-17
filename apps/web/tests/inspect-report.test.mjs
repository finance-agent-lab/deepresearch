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
    old = false,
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
              chapterChecks: [
                {
                  line: 2,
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
  return { status, review, md };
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
