import assert from 'node:assert/strict';
import { descriptiveClauses } from './research-fixtures.mjs';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import {
  inferenceScope,
  verifyInferences,
} from '../src/lib/agents/search/reportInferenceScope.ts';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/lib/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { inferenceReviewer } =
  await import('../src/lib/agents/search/reportInference.ts');
const { repairClaims, repairInferences, reviewManuscript } =
  await import('../src/lib/agents/search/reportEditor.ts');
const { reportContext, reportQuestion } =
  await import('../src/lib/agents/search/reportContext.ts');
hooks.deregister();
const src = (content, meta = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...meta },
});

test('a prose retry can confirm existing focused anchors only for the same decision and exact original quotes', async () => {
  const observations = ['露天区域午后温度也下降', '遮阴区域午后温度下降'];
  const sources = observations.map((s) => src('现场记录，' + s + '。'));
  const reason = '两组可能同受天气变化影响';
  const judgment = '不能单独归因于遮阴';
  const challenge = '需要同一风况下的配对观察';
  const report =
    '## 降温效果\n\n报告显示两组午后温度均下降[1][2]。\n\n' +
    reason +
    '，' +
    judgment +
    '。' +
    challenge +
    '。';
  for (const mode of [
    'echo',
    'blank',
    'invented',
    'wrong quote',
    'line',
    'missing',
    'changed argument',
    'changed disposition',
    'bad first pass',
  ]) {
    let attempts = 0;
    const llm = {
      modelId: 'gpt-4o',
      async generateObject({ schema, messages }) {
        const request = JSON.parse(messages[1].content);
        if (schema.shape.relations) return descriptiveClauses(request);
        if (request.objections) return { reviews: [{
          id: 1, verdict: 'supported', relation: 'contradicts', fault: 'none',
          basis: '两地都变冷，排除只有遮阴组降温。',
        }] };
        if (schema.shape.reviews)
          return {
            reviews: request.targets.map(({ id }) => ({
              id,
              verdict: 'bounded',
              evidence: [],
              basis: '两地均有观测',
              alternative: '共同天气变化',
              test: '同一时段配对',
            })),
          };
        const retry = ++attempts === 2;
        const evidenceChecks = sources.map(({ content }, i) => ({
          id: i + 1,
          line: 3,
          quote: content,
          claim: retry ? (mode === 'blank' ? '' : observations[i]) : '@c',
        }));
        if (!retry && mode === 'bad first pass')
          evidenceChecks[0].quote = '错误引用的未核实原文';
        if (retry) {
          assert.match(messages.at(-1).content, /effect 未逐字定位/);
          if (mode !== 'bad first pass')
            assert.ok(
              JSON.parse(messages.at(-2).content).evidenceChecks.every(
                (e) => e.claim === '@c',
              ),
            );
          if (mode === 'invented')
            evidenceChecks[0].claim = '两组均已证明存在因果关系';
          if (mode === 'wrong quote')
            evidenceChecks[0].quote = evidenceChecks[1].quote;
          if (mode === 'line') evidenceChecks[0].line = 5;
          if (mode === 'missing') evidenceChecks.pop();
        }
        return {
          notes: ['复核降温判断'],
          blockers: [],
          edits: [],
          evidenceChecks,
          integration: null,
          contrast: null,
          chapterChecks: [
            {
              line: 3,
              interpretationLine: 5,
              treatment: 'analysis',
              finding: '两组都有变化',
              limitation: '缺少隔离试验',
              interpretation: '不能判断因果',
              argument: {
                reason,
                judgment:
                  retry && mode === 'changed argument'
                    ? '单独归因于遮阴'
                    : judgment,
                challenge,
              },
              counterChecks: [
                {
                  counterIndex: 1,
                  line: 3,
                  quote: sources[0].content,
                  disposition:
                    retry && mode === 'changed disposition'
                      ? 'weakened'
                      : 'accepted',
                  observation: '两组午后温度均下降',
                  reason,
                  effect: retry ? judgment : '审稿人自写的结论',
                },
              ],
            },
          ],
        };
      },
    };
    const run = reviewManuscript(
      { config: { llm }, followUp: '能否归因于遮阴？', chatHistory: [] },
      { readReport: () => report },
      [['降温效果']],
      evidenceContext(sources),
      () => [],
      [],
      [
        {
          section: '降温效果',
          supporting: [],
          counter: [{ sourceIndex: 1, quote: sources[0].content }],
          gap: '',
        },
      ],
      {},
      undefined,
      sources,
      [],
      undefined,
      '',
      async () => {},
      true,
    );
    if (mode === 'echo' || mode === 'blank')
      assert.deepEqual((await run).issues, []);
    else await assert.rejects(run, (e) => e.stage === 'report.editor', mode);
    assert.equal(attempts, 2);
  }
});

test('a token collision disables manuscript token recommendations on invalid anchor retries', () => {
  const loc = reviewQuoteLocations(
    '',
    [],
    [],
    [{ line: 1, text: '编号 @m2 已有登记记录。' }],
    [{ proseLines: [1], counter: [] }],
  );
  const error = loc.resolve({
    chapterChecks: [
      {
        argument: {
          judgment: '@m2',
          reason: '登记情况需要复查',
          challenge: '',
        },
      },
    ],
  });
  assert.match(error, /No manuscript token available/);
  assert.doesNotMatch(error + loc.instructions, /@m/);
});

async function reviewCorrection(mode) {
  const quote = '记录只列出了出口处的测量值';
  const sources = [
    src(quote + (mode === 'short confirmation' ? '。编号 @m1' : '。')),
  ];
  const title = '管线损耗';
  const appended = mode === 'unchanged clause';
  const direction = mode === 'direction' || appended;
  const first =
    mode === 'gap'
      ? '出口处留有测量值，入口处情况有待复核，无法判断管线损耗'
      : direction
        ? '出口处留有测量值，因此足以推翻管线存在损耗的判断'
        : '出口处留有测量值，因此已经足以判断管线损耗';
  const reason = '摘录未提供入口处的测量值';
  const judgment = '无法判断管线损耗';
  const revised = '出口处留有测量值，' + reason + '，' + judgment;
  const descriptive = '出口处留有测量值，记录列出了出口的测量信息';
  const paragraph = (s) => s + '[1]。';
  const replacement = (appended ? paragraph(first) : '') + paragraph(revised);
  let report = '## ' + title + '\n\n' + paragraph(first);
  if (mode === 'wrong line') report += '\n\n同一管线还需要核实测量时间。';
  const inspected = [];
  const events = [];
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ schema, messages }) {
      const request = JSON.parse(messages[1].content);
      const current = report.split('\n')[2];
      const corrected = current === replacement;
      const pending = current === paragraph(descriptive);
      if (schema.shape.relations) {
        const reading = descriptiveClauses(request);
        if (direction) {
          events.push('read');
          // Simulate a later reader overlooking the unchanged first clause
          // and recognizing only the newly appended, valid qualification.
          const target = appended && corrected ? 2 : 1;
          assert.equal(
            request.units[1].claim,
            appended ? paragraph(first) : current,
          );
          reading.relations[target] = {
            id: target + 1,
            kind: 'argument',
            links: [
              {
                premise: corrected ? reason : '出口处留有测量值',
                proposition: corrected ? '可以判断管线损耗' : '管线存在损耗',
                force: corrected ? 'does_not_prove' : 'refutes',
                changeFrom: null,
              },
            ],
          };
        }
        return reading;
      }
      if (schema.shape.judgments) {
        events.push('judge');
        assert.equal(
          request.pairs[0].premise,
          corrected ? reason : '出口处留有测量值',
        );
        return {
          judgments: [
            {
              id: 1,
              direction: 'open',
              necessary: false,
              evidence: ['1.1'],
              basis: '出口单点观测不能排除损耗',
            },
          ],
        };
      }
      if (schema.shape.possibilities) {
        assert.ok(corrected);
        return { possibilities: [{
          id: request.id, together: true, premiseAlone: true, propositionAlone: true,
          basis: '出口的单一读数不决定入口读数及管线损耗。',
        }] };
      }
      if (schema.shape.reviews) {
        events.push('inference');
        return {
          reviews: request.targets.map(({ id, line }) => ({
            id,
            verdict:
              !direction &&
              mode !== 'gap' &&
              !corrected &&
              !pending &&
              line === 3
                ? 'unsupported'
                : 'bounded',
            evidence: [],
            basis: '出口单点观测',
            alternative: '输入流量不同',
            test: '同时测量进出流量',
          })),
        };
      }
      if (request.paragraphs) {
        if (direction)
          assert.match(request.findings[0], /第3行.*出口单点观测不能排除损耗/);
        else if (mode === 'withdrawn rebuttal')
          assert.match(request.findings[0], /^第3行，推论需要核对/);
        else if (pending)
          assert.match(request.findings[0], /^第3行，章节只作描述/);
        else assert.equal(mode, 'gap');
        if (appended) {
          events.push('attempt');
          return {
            edits: [
              {
                line: 3,
                reason: '只添加限定，原推论未更正',
                replacement,
              },
            ],
          };
        }
        events.push('correction');
        assert.deepEqual(
          request.paragraphs.map((p) => p.line),
          [3],
        );
        return {
          edits: [
            { line: 3, reason: '说明所缺对照', replacement: revised + '。[1]' },
          ],
        };
      }
      events.push('editor');
      assert.match(messages[0].content, /exactly 1 chapterChecks/);
      if (mode === 'failed audit' && messages.length > 2)
        assert.match(messages.at(-1).content, /需同时标注两个测量来源/);
      assert.deepEqual(request.chapters[0].gapLines, corrected ? [3] : []);
      assert.equal(
        request.manuscript[2].text,
        corrected ? replacement : paragraph(pending ? descriptive : first),
      );
      const review = {
        notes: ['检查观测边界'],
        blockers: [],
        edits: [],
        integration: null,
        contrast: null,
        chapterChecks: [
          {
            line: 3,
            finding: '只有出口测量',
            limitation: '缺少对照',
            treatment: 'evidence_gap',
            interpretationLine: 3,
            interpretation: '无法比较',
            counterChecks: [],
            argument: {
              judgment,
              reason: corrected ? reason : '入口处情况有待复核',
              challenge: '',
            },
          },
        ],
        evidenceChecks: [{ id: 1, line: 3, quote, claim: '出口处留有测量值' }],
      };
      if (direction && !corrected) {
        // The causal review passed and the editor accepts the actual quote.
        // Neither grants an exception for the disputed direction.
        assert.equal(schema.shape.rebuttals, undefined);
        const [finding] = request.inferenceFindings;
        assert.equal(finding.id, undefined);
        assert.equal(finding.clause, 2);
        assert.equal(finding.claim, current);
        review.chapterChecks[0].treatment = 'analysis';
        review.chapterChecks[0].interpretation = '排除损耗';
        review.chapterChecks[0].argument = {
          reason: '出口处留有测量值',
          judgment: '足以推翻管线存在损耗的判断',
          challenge: '',
        };
        return review;
      }
      if (mode === 'gap') {
        assert.deepEqual(request.reviewQuestions, [
          { line: 3, alternative: '输入流量不同', test: '同时测量进出流量' },
        ]);
        assert.equal(request.inferenceFindings, undefined);
        return review;
      }
      if (pending) {
        review.chapterChecks[0].treatment = 'descriptive_only';
        review.evidenceChecks = [];
        return review;
      }
      if (!corrected) {
        assert.equal(request.inferenceFindings[0].line, 3);
        if (mode.endsWith('rebuttal')) {
          const retry = messages.length > 2;
          if (retry) {
            const feedback = messages.at(-1).content;
            assert.match(feedback, /"line":3,"tokens":\["@q1"/);
            assert.match(feedback, /citationTargets id 1/);
          }
          review.chapterChecks[0].treatment = 'analysis';
          review.evidenceChecks = [];
          review.rebuttals =
            retry && mode === 'withdrawn rebuttal'
              ? []
              : [
                  {
                    id: request.inferenceFindings[0].id,
                    token:
                      retry && mode === 'unverified rebuttal' ? '@q1' : '@m1',
                    error: 'invented_stronger_claim',
                    reason:
                      '质疑把作者说明存在出口测量的观察误解为断定入口情况。',
                  },
                ];
          return review;
        }
        // The model made one check per paragraph and used @c on an
        // unfocused target. Only the independent repair can be considered.
        review.chapterChecks.push(review.chapterChecks[0]);
        review.evidenceChecks[0].claim = '@c';
        review.notes = ['不可沿用的旧结论'];
        review.rebuttals = [];
        review.edits = [
          { line: 3, reason: '撤回过度推论', replacement: revised + '。[1]' },
        ];
        if (mode === 'descriptive')
          review.edits[0].replacement = paragraph(descriptive);
        if (mode === 'blocked') review.blockers.push('第3行，另有材料错误');
        if (mode === 'misdirected') review.edits[0].line = 1;
        if (mode === 'preserved claim')
          review.edits[0].replacement = paragraph(first) + '还需要进一步观察。';
      } else {
        assert.match(request.outstanding[0], /第3行/);
        if (mode === 'wrong line') {
          if (messages.length === 2) {
            review.chapterChecks[0].interpretationLine = 5;
            // The citation sits before the full stop in the manuscript.
            review.chapterChecks[0].argument.judgment = judgment + '。';
          } else {
            assert.ok(
              messages
                .at(-1)
                .content.includes(
                  '"interpretationLine":5,"judgmentLines":[3],"reasonLines":[3]',
                ),
            );
            assert.match(
              messages.at(-1).content,
              /"manuscriptPhrasesByLine":\{"3":\["@m/,
            );
          }
        }
        if (mode === 'short confirmation') {
          review.chapterChecks[0].argument.judgment = '无法';
          if (messages.length > 2) {
            const feedback = messages.at(-1).content;
            assert.match(
              feedback,
              /argument.judgment 仅有2个文字字符，至少需要5个/,
            );
            assert.match(feedback, /"judgmentLines":\[\],"reasonLines":\[3\]/);
            assert.doesNotMatch(feedback, /@m|manuscriptPhrasesByLine/);
          }
        }
        if (mode === 'invalid confirmation')
          review.evidenceChecks[0].claim = '@c';
        if (mode === 'confirmation edit')
          review.edits.push({
            line: 3,
            reason: '另改措辞',
            replacement: '仅知出口处读数，仍缺少必要对照[1]。',
          });
      }
      return review;
    },
  };
  const run = reviewManuscript(
    { config: { llm }, followUp: '能否判断管线损耗？', chatHistory: [] },
    {
      readReport: () => report,
      readGroup: () => report,
      revise: (_, next) => {
        report = next;
      },
    },
    [[title]],
    evidenceContext(sources),
    (_, diagnostics) => {
      if (mode !== 'failed audit') return [];
      diagnostics?.push('需同时标注两个测量来源');
      return ['缺少依据'];
    },
    [],
    [
      {
        section: title,
        supporting: [{ sourceIndex: 1, quote }],
        counter: [],
        gap: '',
      },
    ],
    {},
    undefined,
    sources,
    [],
    undefined,
    '',
    async (s) => inspected.push(s),
    true,
  );
  if (appended) {
    await assert.rejects(run, (e) => e.stage === 'report.editor.corrections');
    assert.equal(report, '## ' + title + '\n\n' + paragraph(first));
    assert.deepEqual(events.slice(-2), ['attempt', 'attempt']);
    return;
  }
  if (
    ![
      'gap',
      'repair',
      'direction',
      'wrong line',
      'withdrawn rebuttal',
      'descriptive',
    ].includes(mode)
  ) {
    await assert.rejects(run, (e) => e.stage === 'report.editor');
    const confirmation = mode.includes('confirmation');
    assert.equal(
      report,
      '## ' + title + '\n\n' + paragraph(confirmation ? revised : first),
    );
    if (confirmation) assert.deepEqual(inspected, [paragraph(revised)]);
    if (['misdirected', 'preserved claim', 'blocked'].includes(mode))
      assert.equal(inspected.length, 0);
    return;
  }
  const result = await run;
  if (direction)
    assert.equal(report, '## ' + title + '\n\n' + paragraph(revised));
  assert.doesNotMatch(JSON.stringify(result), /不可沿用的旧结论/);
  assert.deepEqual(inspected, [
    ...(mode === 'descriptive' ? [paragraph(descriptive)] : []),
    paragraph(revised),
  ]);
  assert.deepEqual(events, [
    'inference',
    ...(direction ? ['read', 'judge'] : []),
    'editor',
    ...(mode === 'gap' || direction ? ['correction'] : []),
    ...(mode === 'withdrawn rebuttal' ? ['editor', 'correction'] : []),
    ...(mode === 'descriptive' ? ['inference', 'editor', 'correction'] : []),
    'inference',
    ...(direction ? ['read', 'judge'] : []),
    'editor',
    ...(mode === 'wrong line' ? ['editor'] : []),
  ]);
  assert.deepEqual(result.issues, []);
}
test('a targeted repair cannot retain a disputed clause by appending a valid qualification to its line', () =>
  reviewCorrection('unchanged clause'));

async function sharedLineReview(mode) {
  const quote = '记录只列出了出口处的测量值';
  const sources = [src(quote + '。')];
  const title = '管线损耗';
  const observation = '出口处留有测量值';
  const rebut = ['targeted rebuttal', 'direct rebuttal', 'changed rebuttal'].includes(mode);
  const first = observation + (rebut ? '' : '，足以证明管线没有损耗') + '[1]。';
  const second = '入口流量必然恒定[1]。';
  const reason = '摘录未提供入口处的测量值';
  const judgment = '无法判断管线损耗';
  const corrected = first + reason + '，' + judgment + '。';
  const original = '## ' + title + '\n\n' + first + second;
  let report = original;
  let corrections = 0;
  let confirmations = 0;
  const proof = {
    id: 1, token: '@q1', error: 'invented_stronger_claim',
    reason: '首句只说出口处有测量记录，没有断定入口读数或管线损耗。',
  };
  const edit = (replacement) => ({ line: 3, reason: '按原文限定测量结论', replacement });
  const llm = {
    modelId: 'gpt-4o',
    generateObject({ schema, messages }) {
      const request = JSON.parse(messages[1].content);
      const confirmation = report !== original;
      if (schema.shape.relations) return descriptiveClauses(request);
      if (schema.shape.reviews) {
        return { reviews: request.targets.map(({ id }) => ({
          id, verdict: id === 1 || !confirmation ? 'unsupported' : 'bounded',
          evidence: ['1.1'],
          basis: id === 1 ? '出口数据不能排除管线损耗' : '出口数据不能证明入口恒定',
          alternative: '两端流量不同', test: '同时测量两端流量',
        })) };
      }
      if (request.paragraphs) {
        corrections++;
        assert.deepEqual(request.disputedClauses.map((f) => [f.id, f.claim]),
          rebut ? [[2, second]] : [[1, first], [2, second]]);
        assert.match(request.disputedClauses.at(-1).reason, /不能证明入口恒定/);
        if (mode === 'separate') {
          assert.equal(request.findings.length, 3);
          assert.ok(request.findings.some((s) => s.includes('不能排除管线损耗')));
          assert.ok(request.findings.some((s) => s.includes('不能证明入口恒定')));
          return { edits: [] };
        }
        // This overwrites a partial edit of the first sentence. When that
        // sentence was not rebutted the original objection must still apply.
        return { edits: [edit(corrected)] };
      }
      if (confirmation) {
        confirmations++;
        assert.equal(report.split('\n')[2], corrected);
        assert.deepEqual(request.inferenceFindings.map((f) => f.id), [1]);
      }
      const result = {
        notes: ['逐句核实测量结论'], blockers: [], edits: [],
        integration: null, contrast: null, rebuttals: rebut ? [proof] : [],
        chapterChecks: [{
          line: 3, interpretationLine: 3, finding: '只有出口测量', limitation: '缺少入口对照',
          treatment: confirmation ? 'evidence_gap' : 'analysis', interpretation: '不能判断损耗',
          counterChecks: [], argument: { judgment, reason, challenge: '' },
        }],
        evidenceChecks: confirmation ? [{ id: 1, line: 3, quote, claim: observation }] : [],
      };
      if (!confirmation) {
        if (mode === 'separate') result.blockers = ['第3行，另需说明测量日期。'];
        if (mode === 'partial') result.edits = [edit(observation + '[1]。' + second)];
        if (mode === 'direct rebuttal') result.edits = [edit(corrected)];
        if (mode === 'changed rebuttal') result.edits = [edit('不能确认' + corrected)];
      }
      return result;
    },
  };
  const run = reviewManuscript(
    { config: { llm }, followUp: '能否判断管线损耗？', chatHistory: [] },
    {
      readReport: () => report, readGroup: () => report,
      revise: (_, next) => { report = next; },
    },
    [[title]], evidenceContext(sources), () => [], [],
    [{ section: title, supporting: [{ sourceIndex: 1, quote }], counter: [], gap: '' }],
    {}, undefined, sources, [], undefined, '', async () => {}, true,
  );
  if (mode === 'partial' || mode === 'changed rebuttal') {
    await assert.rejects(run, {
      stage: mode === 'partial' ? 'report.editor.corrections' : 'report.editor',
    });
    assert.equal(report, original);
    assert.equal(corrections, mode === 'partial' ? 2 : 0);
    return;
  }
  const result = await run;
  assert.equal(corrections, mode === 'direct rebuttal' ? 0 : 1);
  if (mode === 'separate') {
    assert.equal(result.issues.length, 3);
    assert.equal(report, original);
    return;
  }
  assert.deepEqual(result.issues, []);
  assert.equal(confirmations, 1);
}

test('an unrelated blocker cannot hide two separate causal objections on its line', () =>
  sharedLineReview('separate'));
test('a correction replacing a partial edit must address both original sentences', () =>
  sharedLineReview('partial'));
test('a proven misreading survives a same-line edit only for the unchanged sentence', async () => {
  await sharedLineReview('direct rebuttal');
  await sharedLineReview('targeted rebuttal');
  await sharedLineReview('changed rebuttal');
});

test('a real quote and favorable reviews cannot waive a reversed relation before correction and independent recheck', () =>
  reviewCorrection('direction'));
test('an unlocatable gap must be rewritten on the chosen line and independently rechecked before publication', () =>
  reviewCorrection('gap'));
test('a mismatched interpretation line requires reselection with literal manuscript matches', () =>
  reviewCorrection('wrong line'));
test('a descriptive chapter on confirmation requires targeted correction and a new full review', () =>
  reviewCorrection('descriptive'));
test('withdrawing a manuscript-only rebuttal preserves the independent objection until full re-review', () =>
  reviewCorrection('withdrawn rebuttal'));
test('neither a manuscript token nor a valid rebuttal replaces publication evidence checks', async () => {
  await reviewCorrection('repeated rebuttal');
  await reviewCorrection('unverified rebuttal');
});
for (const mode of [
  'repair',
  'blocked',
  'misdirected',
  'preserved claim',
  'failed audit',
  'invalid confirmation',
  'short confirmation',
  'confirmation edit',
])
  test(
    'a malformed draft verdict cannot approve an inference correction: ' + mode,
    () => reviewCorrection(mode),
  );
const text = '本期合并经营活动现金净额低于当期购建固定资产的现金支出。';
const sources = [
  src(
    '[PDF 第 1 页]\n报告还列出其他业务。\n[PDF 第 4 页]\n' +
      text +
      '\n[PDF 第 5 页]\n[OCR 待核]\n某项目增量现金流为负。',
  ),
  src('[网页 第 6 段]\n业务板块 | 本年金额\n同表 [网页 第 8 段]\n工程 | 100'),
  src('来源不完整', { evidenceType: 'snippet' }),
  src('提到敏感性', { unverified: true }),
];
const statement =
  '集团经营现金少于购建支出，所以新增产线一定亏损[1]（PDF 第 4 页）。';
const check = (id, extra = {}) => ({
  id,
  verdict: 'unsupported',
  evidence: ['1.2'],
  basis: '集团经营现金未覆盖购建支出。',
  alternative: '存量业务周转变化也会影响集团净流入。',
  test: '须比较新增项目相对基准的增量收支。',
  ...extra,
});
const model = (callback) => ({
  modelId: 'gpt-4o',
  async generateObject({ schema, messages }) {
    const { targets, passages } = JSON.parse(messages[1].content);
    return schema.parse({ reviews: callback(targets, passages, messages) });
  },
});
test('causal review shares one complete paragraph across every sentence in a batch', async () => {
  const text = Array.from({ length: 24 }, (_, i) => '记录第' + (i + 1) + '次观测结果。').join('');
  const seen = [];
  const review = inferenceReviewer(model((targets, _, messages) => {
    const body = JSON.parse(messages[1].content);
    assert.equal(body.manuscriptContext.text, text);
    assert.equal(body.paragraphs, undefined);
    for (const target of targets) {
      assert.equal('paragraph' in target, false);
      assert.equal(target.line, 1);
      seen.push(target.id);
    }
    return targets.map(({ id }) => check(id, { verdict: 'bounded', evidence: [] }));
  }), [], []);
  await review(text);
  assert.deepEqual(seen, Array.from({ length: 24 }, (_, i) => i + 1));
});

test('different tests on one line reach the editor once each, in manuscript order', async () => {
  const controls = [
    { alternative: '共同环境变化', test: '比较未干预组' },
    { alternative: '操作本身影响', test: '比较模拟操作组' },
  ];
  const review = inferenceReviewer(
    model((targets) =>
      targets.map(({ id }) =>
        check(id, {
          verdict: 'bounded',
          evidence: [],
          ...controls[id === 1 ? 0 : 1],
        }),
      ),
    ),
    [],
    [],
  );
  const result = await review(
    '若单独干预后改善，可提供支持。还需排除操作本身的影响。应增加模拟操作。\n另一个样本也需核对操作过程。',
  );
  assert.deepEqual(result.questions, [
    { line: 1, ...controls[0] },
    { line: 1, ...controls[1] },
    { line: 2, ...controls[1] },
  ]);
  assert.deepEqual(result.findings, []);
});

test('extra tests on a closing line cannot displace other lines under a tight budget', async () => {
  const review = inferenceReviewer(
    model((targets) =>
      targets.map(({ id }) =>
        check(id, {
          verdict: 'bounded',
          evidence: [],
          test: '对照方法' + id + ' matching'.repeat(350),
        }),
      ),
    ),
    [],
    [],
  );
  const draft = '先核对观测。\n' + '还需对照。'.repeat(10);
  const { questions } = await review(draft);
  assert.deepEqual([...new Set(questions.map((q) => q.line))], [1, 2]);
  assert.match(questions.at(-1).test, /^对照方法11 /);
  assert.ok(questions.length > 2 && questions.length < 11);
});

test('every prose sentence reaches the reviewer including questions and denials', () => {
  const text = [
    '若集团现金不能覆盖支出，就可以认定新增产线亏损[1]（PDF 第 4 页）。',
    '集团现金不足以覆盖投资[1]（PDF 第 4 页）。因此下调对新增产线回报的判断。',
    statement,
    'The acquisition caused margins to rise [1] (PDF p. 4).',
    '模型输出导致的错判是否有所改善？',
    '不能证明成本下降。',
    '不能认定新增产线盈利。',
    '不应据此下调对新项目回报的判断。',
    '无法确认企业整体生产率有所提升。',
    '已保护的内容导致误判。',
    '```',
    'the acquisition led to record profits',
    '```',
  ].join('\n');
  const tasks = inferenceScope(sources, ['已保护的内容导致误判。']).select(
    text,
  );
  assert.deepEqual(
    tasks.map((t) => t.line),
    [1, 2, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.ok(tasks.slice(0, 5).every((t) => t.evidence.join() === '1.2'));
  assert.ok(tasks.slice(5).every((t) => !t.evidence.length));
});

test('an inference can never borrow another page, table row, paragraph, unverified source or link', () => {
  const { select, index } = inferenceScope(sources, []);
  for (const [ref, ids] of [
    ['[1]（PDF 第 1 页）', ['1.1']],
    ['[1]（PDF 第 5 页）', []],
    ['[1]', []],
    ['[3][4]', []],
    ['[2](https://example.com)', []],
    ['[2]（网页第9段）', []],
    ['[2]（网页第8段）[2]', ['2.1.2']],
    ['[2]（网页第6段）', ['2.1']],
    ['[1]（PDF 第 4 页）[2]（网页第8段）', ['1.2', '2.1.2']],
  ])
    assert.deepEqual(
      select('另一事件[2]。该因素导致价格下跌' + ref + '。').at(-1).evidence,
      ids,
      ref,
    );
  assert.equal(index.get('2.1.2').text, '工程 | 100');
  assert.ok(!index.get('2.1').text.includes('100'));
});

test('edits invalidate the reviewed context, including when only its factual premise changes', async () => {
  let calls = 0;
  const inspect = inferenceReviewer(
    model((targets, passages) => {
      calls++;
      if (!passages.length)
        return targets.map((t) =>
          check(t.id, { evidence: [], verdict: 'bounded' }),
        );
      assert.deepEqual(
        passages.map((p) => p.id),
        ['1.2'],
      );
      return targets.map((t) => check(t.id));
    }),
    sources,
    [],
  );
  const draft = '观察到库存增加。' + statement;
  const original = await inspect(draft);
  assert.equal(original.findings.length, 2);
  assert.equal((await inspect(draft)).batches, 0);
  assert.equal((await inspect(draft.replace('增加', '下降'))).batches, 1);
  assert.equal(
    (await inspect('集团经营现金覆盖不足，无法推断单个项目盈亏。')).reviews
      .length,
    1,
  );
  assert.equal(calls, 3);
});

test('inference sees the scoped question and counterexample without borrowing its passage', async () => {
  const quote = '未清扫的备用仪器也同步恢复。';
  const sources = [src('清扫时也重启了采集器。'), src(quote)];
  const sections = [
    {
      section: '读数恢复',
      gap: '缺少单独重启的试验',
      supporting: [],
      counter: [{ sourceIndex: 2, quote }],
    },
  ];
  const report =
    '## 读数恢复\n\n清扫时也重启了采集器[1]。\n\n' +
    quote.slice(0, -1) +
    '[2]。';
  const analysis = '无批准的复算步骤';
  let calls = 0;
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      const body = JSON.parse(messages[1].content);
      calls++;
      assert.equal(body.question, reportQuestion(input));
      assert.match(body.question, /仅据附件/);
      assert.match(body.question, /能否归因于清扫/);
      assert.doesNotMatch(body.question, /无关旧题|未核实的旧回答/);
      assert.equal(body.manuscriptContext.text, report);
      assert.equal(body.approvedArithmetic, analysis);
      assert.deepEqual(body.chapters[0].counter, sections[0].counter);
      assert.deepEqual(body.chapters[0].lines, calls <= 2 ? [3, 5] : [3]);
      if (calls > 2)
        assert.deepEqual(
          body.passages.map((p) => p.id),
          ['1.1'],
        );
      assert.deepEqual(body.targets[0].evidence, ['1.1']);
      // A real counter from another line is still foreign to this target.
      return {
        reviews: body.targets.map((t) => check(t.id, { evidence: ['2.1'] })),
      };
    },
  };
  const input = {
    followUp: '能否归因于清扫？',
    config: { llm, fileIds: ['local'] },
    chatHistory: [
      { role: 'user', content: '无关旧题' },
      { role: 'user', content: '仅据附件' },
      { role: 'assistant', content: '未核实的旧回答' },
    ],
  };
  input.chatHistory = reportContext(input, {
    firstRelevantTurn: 2,
    policy: 'local',
    allowPriorAnswers: true,
  }).history;
  await assert.rejects(
    reviewManuscript(
      input,
      { readReport: () => report },
      [['读数恢复']],
      evidenceContext(sources),
      () => [],
      [],
      sections,
      {},
      undefined,
      sources,
      [],
      undefined,
      analysis,
      async () => {},
      true,
    ),
    (e) => e.stage === 'report.inference',
  );
  assert.equal(calls, 4);
});

test('long drafts share only nearby context and invalidate each affected batch', async (t) => {
  // Keep the draft above the full-context threshold while fitting each
  // 24-target batch and its adjacent paragraphs in this model window.
  const previous = process.env.OPENAI_MODEL_CONTEXT_WINDOWS;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_MODEL_CONTEXT_WINDOWS;
    else process.env.OPENAI_MODEL_CONTEXT_WINDOWS = previous;
  });
  process.env.OPENAI_MODEL_CONTEXT_WINDOWS = '{"gpt-4o":16384}';
  const paragraphs = Array.from(
    { length: 50 },
    (_, i) => '项目' + i + '的' + '当期观察'.repeat(65) + '需复核[1]。',
  );
  const requests = [];
  const context = {
    question: '逐项比较',
    analysis: '复算结果 −10.00%',
    sections: [{ section: '项目', supporting: [], counter: [], gap: '' }],
  };
  const inspect = inferenceReviewer(
    model((targets, _, messages) => {
      requests.push(JSON.parse(messages[1].content));
      return targets.map((t) => check(t.id, { evidence: t.evidence }));
    }),
    [src('本期观察。')],
    [],
    context,
  );
  const draft = () => ['## 项目', ...paragraphs].join('\n\n');
  assert.equal((await inspect(draft())).batches, 3);
  assert.equal(requests[0].manuscriptContext.text, undefined);
  assert.deepEqual(requests.flatMap((r) => r.paragraphs.map((p) => p.text)), paragraphs);
  assert.ok(requests.every((r) => r.targets.every((t) => !('paragraph' in t))));
  assert.equal(
    requests[0].manuscriptContext.neighbors.at(-1).text,
    paragraphs[24],
  );
  assert.ok(!JSON.stringify(requests[0]).includes(paragraphs[49]));
  assert.equal(requests[2].chapters[0].section, '项目');
  assert.equal((await inspect(draft())).batches, 0);
  paragraphs[24] = paragraphs[24].replace('需复核', '已复核');
  assert.equal((await inspect(draft())).batches, 2);
  assert.deepEqual(
    requests.slice(3).map((r) => r.targets[0].id),
    [1, 25],
  );
  assert.equal(
    requests[3].manuscriptContext.neighbors.at(-1).text,
    paragraphs[24],
  );
  context.analysis = '剔除补助后 −3.64%';
  assert.equal((await inspect(draft())).batches, 3);
});

test('both local repairs preserve the same scope and await a full candidate review', async () => {
  const line = '仅因件量增加，单票利润下降了99%[1]。';
  const fixed = '单票利润下降不能仅归因于件量变化[1]。';
  const report = '## 单票对比\n\n' + line + '\n\n下一步应核对成本口径。';
  const scope = {
    prior: '前一节列示报告口径。',
    analysis: '剔除补助后 −3.64%',
    sources: [src('业务利润含一次性补助。')],
    sections: [
      {
        section: '单票对比',
        gap: '',
        supporting: [],
        counter: [{ sourceIndex: 1, quote: '业务利润含一次性补助。' }],
      },
    ],
  };
  const input = {
    followUp: '比较变化',
    chatHistory: [{ role: 'user', content: '仅据附件' }],
    config: {
      llm: {
        modelId: 'gpt-4o',
        async generateObject({ messages }) {
          const body = JSON.parse(messages[1].content);
          assert.equal(body.question, reportQuestion(input));
          assert.deepEqual(
            body.paragraphs.map((l) => l.line),
            [3],
          );
          assert.equal(body.manuscriptContext.text, report);
          assert.equal(body.manuscriptContext.preceding, scope.prior);
          assert.equal(body.approvedArithmetic, scope.analysis);
          assert.deepEqual(body.chapters[0].counter, scope.sections[0].counter);
          assert.match(messages[0].content, /All records here are unpaged/);
          return {
            edits: [{ line: 3, reason: '移除不当归因', replacement: fixed }],
          };
        },
      },
    },
  };
  const evidence = evidenceContext(scope.sources);
  const audit = (s) => (s.includes('99%') ? ['99%'] : []);
  const reviewed = [];
  const review = async (candidate) => {
    reviewed.push(candidate);
    return reviewed.length === 1 ? [] : ['缺少已核实的复算结果'];
  };
  const result = await repairClaims(
    input,
    report,
    evidence,
    audit,
    audit(report),
    review,
    [],
    scope,
  );
  assert.equal(result.content, report.replace(line, fixed));
  assert.equal(
    await repairInferences(
      input,
      report,
      ['第3行，件量不足以识别原因。'],
      evidence,
      audit,
      [],
      review,
      scope,
    ),
    undefined,
  );
  assert.deepEqual(reviewed, [result.content, result.content]);
});

test('batch limits preserve every candidate and do not truncate the last cited passage', async () => {
  const batches = [];
  const inspect = inferenceReviewer(
    model((targets, passages) => {
      batches.push(targets.length);
      assert.equal(passages.at(-1).text, text);
      return targets.map((t) => check(t.id));
    }),
    sources,
    [],
  );
  const report = Array.from(
    { length: 25 },
    (_, i) => '观察' + i + '。' + statement,
  ).join('\n');
  const result = await inspect(report);
  assert.deepEqual(batches, [24, 24, 2]);
  assert.equal(result.reviews.length, 50);
  assert.equal(result.reviews.at(-1).line, 25);
  assert.equal((await inspect(report)).batches, 0);
});

test('missing decisions, foreign passage IDs, empty analysis and unsupported positive claims fail closed', async () => {
  for (const invalid of [
    [],
    [check(2)],
    [check(1, { test: '' })],
    [check(1, { alternative: '无' })],
    [check(1, { evidence: ['1.1'] })],
    [check(1, { evidence: [], verdict: 'identified_effect' })],
    [check(1), check(1)],
  ]) {
    let calls = 0;
    const inspect = inferenceReviewer(
      model(() => {
        calls++;
        return invalid;
      }),
      sources,
      [],
    );
    await assert.rejects(
      inspect(statement),
      (e) => e.stage === 'report.inference',
    );
    assert.equal(calls, 2);
  }
});

test('dissent requires the actual target and its own original passage and survives independent replay', async () => {
  const inspect = inferenceReviewer(
    model(() => [check(1)]),
    sources,
    [],
  );
  const manuscript =
    '现有证据只证明集团经营现金覆盖不足，无法判断项目盈亏[1]（PDF 第 4 页）。';
  const result = await inspect(manuscript);
  const r = {
    id: 1,
    error: 'invented_stronger_claim',
    reason: '原文只比较了集团现金，正文明确说明这种比较无法判断项目的盈亏。',
    token: '@q1',
  };
  const loc = reviewQuoteLocations(evidenceContext(sources), sources, [
    { id: 1, sourceIndex: 1, page: 4 },
  ]);
  const quote = loc.lookup(r.token);
  const proof = result.prove(r, quote);
  assert.equal(proof.quote, text);
  for (const bad of [
    undefined,
    { ...quote, page: 1 },
    { ...quote, text: '没有这项数据' },
    { ...quote, sourceIndex: 2 },
  ])
    assert.equal(result.prove(r, bad), undefined);
  assert.equal(result.prove({ ...r, id: 2 }, quote), undefined);
  assert.equal(result.prove({ ...r, reason: '没错' }, quote), undefined);
  const verify = (p, doc = manuscript, checks = result.reviews) =>
    verifyInferences(doc, sources, [], checks, p);
  assert.equal(verify([proof]), undefined);
  for (const invalid of [
    [],
    [{ ...proof, part: '1.1' }],
    [{ ...proof, quote: '不存在的有效文字证据' }],
    [proof, proof],
  ])
    assert.ok(verify(invalid));
  assert.ok(verify([proof], statement));
  assert.ok(verify([proof], manuscript, []));
});

test('a local causal correction cannot replace a neighboring paragraph, heading or evidence', async () => {
  const line = '销量增长摊薄了固定成本[1]（PDF 第 4 页）。';
  const draft = '## 供给\n\n' + line + '\n\n后续比较。';
  const fixed =
    '销量增长也可能来自库存减少，需核对产量和单位成本[1]（PDF 第 4 页）。';
  const run = (replacement, review = () => []) =>
    repairInferences(
      {
        config: {
          llm: {
            modelId: 'gpt-4o',
            async generateObject() {
              return {
                edits: [
                  { line: 3, replacement, reason: '销量无法识别成本变化' },
                ],
              };
            },
          },
        },
        followUp: '分析销量',
        chatHistory: [],
      },
      draft,
      ['第3行，销量无法识别固定成本。'],
      '原始材料',
      () => [],
      [],
      review,
    );
  assert.equal(await run(fixed), draft.replace(line, fixed));
  assert.equal(await run(fixed, () => ['仍有风险']), undefined);
  await assert.rejects(
    run('## 标题'),
    (e) => e.stage === 'report.editor.corrections',
  );
});

test('all measurement claims retain their own wording and source even without causal connectives', () => {
  const report = [
    '不同地区的结果不同，该研究分析了企业整体生产率[1]。',
    '该研究未分析企业整体生产率[1]。',
    '该研究拟于下阶段分析企业整体生产率[1]。',
    '不能确认该研究分析了企业整体生产率[1]。',
    '是否分析了公司整体生产率[1]？',
    '如果该研究分析了企业整体生产率，需核查方法[1]。',
  ].join('\n');
  const selected = inferenceScope(
    [src('The study did not analyse company-wide productivity.')],
    [],
  ).select(report);
  assert.deepEqual(
    selected.map((t) => t.line),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(selected[0].evidence, ['1.1']);
});

test('inference repair identifies every missing basis independently of invalid evidence', async () => {
  const { invalidAssessment } =
    await import('../src/lib/agents/search/reportInferenceScope.ts');
  const batch = [1, 2, 3, 4].map((id) => ({ id, evidence: ['1.1'] }));
  const rows = batch.map(({ id }) => ({
    id,
    verdict: 'noncausal',
    basis: '',
    test: '',
    alternative: '',
    evidence: [],
  }));
  rows[2].basis = '列示原始资料';
  rows[2].evidence = ['2.1'];
  rows[3].verdict = 'bounded';
  const err = invalidAssessment(batch, rows);
  assert.match(err, /1, 2: basis must be nonempty/);
  assert.match(err, /3: cite only/);
  assert.match(err, /4: state the observation/);
  for (const row of rows) {
    row.basis = '仅列示当期数据';
    row.evidence = [];
  }
  rows[3].alternative = '统计口径改变';
  rows[3].test = '复核统计口径';
  assert.equal(invalidAssessment(batch, rows), undefined);
});

test('even a noncausal observation must explicitly return its unused contrast fields', async () => {
  const { resultSchema, invalidAssessment } =
    await import('../src/lib/agents/search/reportInferenceScope.ts');
  const { zodResponseFormat } = await import('openai/helpers/zod');
  const wire = zodResponseFormat(resultSchema, 'assessments').json_schema
    .schema;
  assert.ok(wire.properties.reviews.items.required.includes('test'));
  const row = {
    id: 1,
    verdict: 'noncausal',
    evidence: ['1.1'],
    basis: '仅报告原文披露数据',
  };
  const parse = (patch) =>
    resultSchema.parse({ reviews: [{ ...row, ...patch }] }).reviews;
  assert.throws(() => parse({}));
  const result = parse({ alternative: '', test: '' });
  assert.deepEqual(result, [{ ...row, alternative: '', test: '' }]);
  const target = [{ id: 1, evidence: ['1.1'] }];
  assert.equal(invalidAssessment(target, result), undefined);
  assert.ok(invalidAssessment(target, parse({ ...result[0], basis: '' })));
  assert.ok(invalidAssessment(target, parse({ ...result[0], evidence: ['2.1'] })));
  for (const verdict of [
    'identified_effect',
    'attributed_explanation',
    'bounded',
    'unsupported',
  ])
    assert.throws(() => parse({ verdict }));
  for (const patch of [{ basis: undefined }, { test: null }, { extra: true }])
    assert.throws(() => parse({ ...result[0], ...patch }));
});
