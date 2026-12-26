import assert from 'node:assert/strict';
import test from 'node:test';
import { zodResponseFormat } from 'openai/helpers/zod';
import { resolveReportContext } from '../src/lib/agents/search/reportContext.ts';
import { intent } from './research-fixtures.mjs';

function request(followUp, generateObject) {
  return {
    followUp,
    chatHistory: [
      { role: 'user', content: '讨论天气' },
      { role: 'assistant', content: '不相关的回答' },
      { role: 'user', content: '仅看附件，比较两个方案' },
      { role: 'assistant', content: '未公开的附件机密' },
      { role: 'user', content: 'Please cover the last quarter as well.' },
    ],
    config: {
      fileIds: ['private-id'],
      sources: ['web'],
      systemInstructions: '中文',
      llm: { modelId: 'gpt-4o', generateObject },
    },
  };
}

test('the first request rejects a spurious history selection and requires an explicit correction', async () => {
  let calls = 0;
  const input = request('仅依据附件核对两份方案。', ({ schema, messages }) => {
    calls++;
    const { properties } = zodResponseFormat(schema, 'intent').json_schema
      .schema;
    assert.equal(properties.firstRelevantTurn.const, 0);
    assert.equal(properties.allowPriorAnswers.const, false);
    assert.match(
      messages[0].content,
      /firstRelevantTurn=0 and allowPriorAnswers=false/,
    );
    assert.deepEqual(JSON.parse(messages[1].content).previousUserTurns, []);
    return schema.parse(
      intent({
        firstRelevantTurn: calls === 1 ? 1 : 0,
        allowPriorAnswers: calls === 1,
        policy: 'local',
        requireFiles: true,
      }),
    );
  });
  input.chatHistory = [{ role: 'assistant', content: '无关的回复' }];
  const result = await resolveReportContext(input);
  assert.equal(calls, 2);
  assert.deepEqual(result.history, []);
  assert.deepEqual(
    result.intent,
    intent({ policy: 'local', requireFiles: true }),
  );
});

test('fixed history does not excuse a malformed decision or authorize unlisted links', async () => {
  for (const decision of [
    { firstRelevantTurn: 1 },
    { firstRelevantTurn: 1.5 },
    { firstRelevantTurn: undefined },
    { allowPriorAnswers: true },
    { allowPriorAnswers: 'true' },
    { approvedLinks: ['https://example.org/other'] },
    { policy: 'local', requirePublic: true },
  ]) {
    const input = request('核对附件。', () => intent(decision));
    input.chatHistory = [];
    await assert.rejects(resolveReportContext(input), {
      stage: 'research.intent',
    });
  }
});

for (const [query, decision] of [
  ['不要简要总结，正文一万字，摘要两百字', { writing: { target: 10000 } }],
  [
    '请把“仅看附件，禁止联网”翻译成英文',
    { report: false, policy: 'local', chinese: false },
  ],
  [
    '不会是想让我联网吧？继续只看原件',
    { policy: 'local', requireFiles: true, firstRelevantTurn: 2 },
  ],
  [
    'Do not forecast. Calculate the YoY change.',
    { chinese: false, allowCalculation: true, forecastRequested: false },
  ],
  ['不要计算，连增幅也只引用原文', { allowCalculation: false }],
  [
    '改用公开数据，不要再参考附件',
    { requirePublic: true, firstRelevantTurn: 3 },
  ],
  [
    '仅参考以下链接 https://example.org/a',
    { policy: 'links', approvedLinks: ['https://example.org/a'] },
  ],
  [
    '现在讨论新的话题，2024年收入，只采用截至2025年3月31日的信息',
    { finance: { kind: 'earnings', cutoff: '2025-03-31', current: false } },
  ],
]) {
  test(
    'applies the structured decision to the entire request — ' + query,
    async () => {
      let calls = 0;
      const expected = intent(decision);
      const result = await resolveReportContext(
        request(query, async ({ schema, messages }) => {
          calls++;
          const spec = zodResponseFormat(schema, 'request').json_schema.schema;
          assert.equal(spec.additionalProperties, false);
          assert.deepEqual(spec.required.sort(), Object.keys(expected).sort());
          const payload = JSON.parse(messages[1].content);
          assert.equal(payload.currentRequest, query);
          assert.equal(payload.previousUserTurns.length, 3);
          assert.doesNotMatch(
            JSON.stringify(messages),
            /未公开的附件机密|不相关的回答|private-id/,
          );
          return expected;
        }),
      );
      assert.deepEqual(result.intent, expected);
      assert.equal(calls, 1);
      assert.equal(
        result.history.length,
        expected.firstRelevantTurn ? 4 - expected.firstRelevantTurn : 0,
      );
      assert.ok(result.history.every((m) => m.role === 'user'));
    },
  );
}
test('identical text follows the resolved scope across tasks', async () => {
  for (const policy of ['local', 'links', 'open']) {
    const result = await resolveReportContext(
      request('继续，下一章 https://example.org/a', async () =>
        intent({
          firstRelevantTurn: 2,
          policy,
          approvedLinks: policy === 'links' ? ['https://example.org/a'] : [],
        }),
      ),
    );
    assert.equal(result.policy, policy);
    assert.equal(result.previous[0], '仅看附件，比较两个方案');
  }
});
test('an incomplete, contradictory or out-of-range decision cannot select a route', async () => {
  for (const invalid of [
    { firstRelevantTurn: 1 },
    intent({ approvedLinks: ['https://invented.example/'] }),
    intent({ requireFiles: true, excludeFiles: true }),
    intent({ policy: 'links', requireFiles: true }),
    intent({ policy: 'local', requirePublic: true }),
    intent({ firstRelevantTurn: 4 }),
    intent({ firstRelevantTurn: 1.5 }),
    intent({ allowCalculation: false, forecastRequested: true }),
    intent({ writing: { target: 500, maximum: 300 } }),
    intent({
      finance: { kind: 'sector', current: false, cutoff: '2025-02-29' },
    }),
  ]) {
    let calls = 0;
    await assert.rejects(
      resolveReportContext(
        request('深度研究，去联网', async () => {
          calls++;
          return invalid;
        }),
      ),
      { message: 'Invalid research plan', stage: 'research.intent' },
    );
    assert.equal(calls, 2);
  }
});
test('corrects a malformed decision once and propagates transport failures', async () => {
  let calls = 0;
  const input = request('请重写', async () =>
    ++calls === 1 ? {} : intent({ policy: 'local', report: false }),
  );
  assert.equal((await resolveReportContext(input)).policy, 'local');
  assert.equal(calls, 2);
  await assert.rejects(
    resolveReportContext(
      request('继续', async () => {
        throw new Error('offline');
      }),
    ),
    /offline/,
  );
});

test('a quoted destination can be declined and a model cannot authorize a different URL', async () => {
  const text = '请看 https://example.org/a ，别访问 https://example.org/b';
  const chosen = ['https://example.org/a'];
  const result = await resolveReportContext(
    request(text, async ({ messages }) => {
      assert.deepEqual(JSON.parse(messages[1].content).candidateLinks, [
        ...chosen,
        'https://example.org/b',
      ]);
      return intent({ approvedLinks: chosen });
    }),
  );
  assert.deepEqual(result.intent.approvedLinks, chosen);
  for (const decision of [
    { policy: 'local', approvedLinks: chosen },
    { policy: 'links', approvedLinks: [] },
    { approvedLinks: ['https://example.org'] },
    { approvedLinks: [...chosen, ...chosen] },
  ])
    await assert.rejects(
      resolveReportContext(request(text, async () => intent(decision))),
      { stage: 'research.intent' },
    );
});

test('candidate URLs preserve meaningful brackets, query strings and only the supplied literal version', async () => {
  const chosen = [
    'https://example.org/wiki/Company_(Group)?x=a%2Bb&city=%E4%B8%AD',
    'https://example.org/a.pdf',
  ];
  const text =
    '对照[原始报告](' +
    chosen[0] +
    ')和“' +
    chosen[1] +
    '”。跳过 https://user:pw@ex.org/x 以及 https://EXAMPLE.org:443/a.pdf.';
  const result = await resolveReportContext(
    request(text, async ({ messages }) => {
      assert.deepEqual(JSON.parse(messages[1].content).candidateLinks, chosen);
      return intent({ policy: 'links', approvedLinks: chosen });
    }),
  );
  assert.deepEqual(result.intent.approvedLinks, chosen);
});

test('explicit URL boundaries and signed query punctuation survive intent confirmation verbatim', async () => {
  const chosen = [
    'https://example.org/data?sig=a%2B%3D!',
    'https://example.org/annual.',
    'https://example.org/paper;1,',
    'https://[2001:db8::1]/a?q=two;',
    'https://example.org/next?u=x,https://example.org/a',
  ];
  const text =
    '核对 ' +
    chosen[0] +
    '、[年报](' +
    chosen[1] +
    ')、“' +
    chosen[2] +
    '”、<' +
    chosen[3] +
    '> 和 <' +
    chosen[4] +
    '>。';
  const result = await resolveReportContext(
    request(text, async ({ messages }) => {
      assert.deepEqual(JSON.parse(messages[1].content).candidateLinks, chosen);
      return intent({ policy: 'links', approvedLinks: chosen });
    }),
  );
  assert.deepEqual(result.intent.approvedLinks, chosen);
});
