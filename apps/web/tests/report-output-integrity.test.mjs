import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import {
  normalizeCitationPosition as position,
  scanCitations,
} from '../src/lib/utils/citations.ts';
import {
  withoutDuplicateTitle,
  outlineIssues,
} from '../src/lib/agents/search/reportAudit.ts';
import { sentences } from '../src/lib/agents/search/reportProse.ts';
import { citationGuidance } from '../src/lib/agents/search/evidence.ts';
import {
  citationIssues,
  quantityIssue,
} from '../src/lib/agents/search/semanticCalculations.ts';
import { researchObject } from '../src/lib/agents/search/researcher/structured.ts';
import { searchError } from '../src/lib/agents/search/errors.ts';
import OpenAILLM from '../src/lib/models/providers/openai/openaiLLM.ts';

test('postposed references keep original groups, physical pages, paragraphs and sentence boundaries', () => {
  const input =
    '甲增长。[1][2]（PDF 第 3、7 页） 乙持平。[2]（网页第 8 段）\nRevenue rose.[3,4]';
  const result = position(input);
  assert.equal(
    result,
    '甲增长[1][2]（PDF 第 3、7 页）。 乙持平[2]（网页第 8 段）。\nRevenue rose[3,4].',
  );
  assert.equal(position(result), result);
  assert.deepEqual(sentences(position('Revenue was 100.[1] Costs were 20.')), [
    'Revenue was 100[1].',
    'Costs were 20.',
  ]);
  assert.deepEqual(
    scanCitations(result).map((r) => r.pages),
    [[], [3, 7], [], []],
  );
  assert.deepEqual(
    sentences('报告称“样本增长。”[1]（网页第 8 段）。 下一句[2]。'),
    ['报告称“样本增长。”[1]（网页第 8 段）。', '下一句[2]。'],
  );
  assert.deepEqual(sentences('原文“增长。”[1] (PDF p. 2) 对照组下降[2]。'), [
    '原文“增长。”[1] (PDF p. 2)',
    '对照组下降[2]。',
  ]);
});

test('citation normalization preserves code, math, links, broken locators and ambiguous prefixes', () => {
  for (const input of [
    '原文“甲。[1] 乙。”',
    '资料。[1](网页第2段.pdf)',
    '前句。 [1]下一句。',
    '甲。[1]乙未披露。',
    '前句。\n[1] 后句。',
    '前句。[1]（PDF 第 3 页',
    '前句。[1] （PDF 第 3 页 未结束',
    '前句。[1](https://example.org)',
    '前句。[1]\n[1]: https://example.org',
    '甲。[1](未完成',
    '1.[2] List item',
    'Dr.[1] Lee',
    'https://example.org/a.[1]',
    '\x60甲。[1] \x60',
    '~~~md\n甲。[1]\n~~~',
    '$$x.[1] + y$$',
    '原文“甲。[1]”',
  ])
    assert.equal(position(input), input);
});

test('a sentence with a postposed reference no longer lends it to a separate quantitative assertion', () => {
  const claim = '本年单票净利润为1.00元';
  const sources = [
    {
      content: claim + '。',
      metadata: { evidenceType: 'excerpt', url: 'https://example.org' },
    },
  ];
  const audit = (text, value = claim) =>
    quantityIssue(
      {
        checkedLines: [1],
        problems: [],
        quantities: [
          {
            line: 1,
            claim: value,
            origin: 'original',
            decimal: '',
            unit: '',
            stepId: '',
            sources: [{ sourceIndex: 1, page: 0, quote: sources[0].content }],
          },
        ],
      },
      '',
      text,
      sources,
    );
  const raw = claim + '。[1] 次年净利为3元。';
  assert.ok(audit(raw));
  assert.equal(audit(position(raw)), undefined);
  assert.ok(audit(position(raw), '次年净利为3元'));
  assert.ok(audit(claim + '。 次年净利为3元[1]。'));
});

const selection = z.object({ status: z.enum(['supported', 'unresolved']) });
const question = [{ role: 'user', content: 'Check the evidence.' }];
const run = (llm) =>
  researchObject(llm, 'report.plan', selection, question, () => undefined);

test('a structured length stop regenerates once with original input, never trusts or replays partial JSON', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({
      choices: [
        {
          finish_reason: calls.length === 1 ? 'length' : 'stop',
          message: {
            role: 'assistant',
            content:
              calls.length === 1
                ? '{"status":"supported","private":"secret"}'
                : '{"status":"unresolved"}',
          },
        },
      ],
    });
  });
  const llm = new OpenAILLM({ apiKey: 'fixture-only', model: 'gpt-6.2-sol' });
  assert.deepEqual(await run(llm), { status: 'unresolved' });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].messages[0], question[0]);
  assert.match(calls[1].messages.at(-1).content, /output limit/);
  assert.doesNotMatch(JSON.stringify(calls[1].messages), /secret/);
});

test('repeated output limits stay distinct from transport errors, cancellation and schema failure', async () => {
  for (const [reason, expected] of [
    ['length', 2],
    ['max_output_tokens', 2],
    ['content_filter', 1],
    [null, 1],
  ]) {
    let calls = 0;
    const error = Object.assign(new Error('Incomplete OpenAI response'), {
      finishReason: reason,
    });
    await assert.rejects(
      run({
        modelId: 'gpt-4o',
        async generateObject() {
          calls++;
          throw error;
        },
      }),
      (e) => e === error,
    );
    assert.equal(calls, expected);
    assert.equal(searchError(error).includes('长度上限'), expected === 2);
  }
  for (const name of ['AbortError', 'APIConnectionTimeoutError']) {
    let calls = 0;
    const error = Object.assign(new Error('sensitive network error'), { name });
    await assert.rejects(
      run({
        modelId: 'gpt-4o',
        async generateObject() {
          calls++;
          throw error;
        },
      }),
      (e) => e === error,
    );
    assert.equal(calls, 1);
  }
});

test('structured feedback supplies field and allowed values without echoing private rejected data', async () => {
  let calls = 0;
  await run({
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      if (!calls++) return { status: 'confidential' };
      const feedback = messages.at(-1).content;
      assert.match(feedback, /status.*supported.*unresolved/);
      assert.doesNotMatch(feedback, /confidential/);
      return { status: 'supported' };
    },
  });
  assert.equal(calls, 2);
});

test('a malformed indexed objection cannot disappear during a schema retry', async () => {
  let calls = 0;
  const schema = z.object({
    problems: z.array(
      z.object({ line: z.number(), quote: z.string(), reason: z.string() }),
    ),
  });
  const llm = {
    modelId: 'gpt-4o',
    async generateObject() {
      return { problems: calls++ === 0 ? ['not a quote'] : [] };
    },
  };
  await assert.rejects(
    researchObject(llm, 'report.quantities', schema, question, () => undefined),
    (e) =>
      e.stage === 'report.quantities' && searchError(e).includes('数量核验'),
  );
  assert.equal(calls, 2);
});

test('a malformed sibling field cannot erase a well-formed objection, including in the native provider', async (t) => {
  const bad = {
    problems: [{ line: 1, quote: '3万元', reason: '无来源' }],
    quantities: [{}],
  };
  const cleaned = { problems: [], quantities: [] };
  const schema = z.object({
    problems: z.array(
      z.object({ line: z.number(), quote: z.string(), reason: z.string() }),
    ),
    quantities: z.array(z.object({ line: z.number() })),
  });
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: JSON.stringify(count++ ? cleaned : bad),
          },
        },
      ],
    }),
  );
  for (const llm of [
    new OpenAILLM({ apiKey: 'fixture-only', model: 'gpt-6.2-sol' }),
    {
      modelId: 'gpt-4o',
      generateObject: async ({ messages }) =>
        messages.length === 1 ? bad : cleaned,
    },
  ])
    await assert.rejects(
      researchObject(
        llm,
        'report.quantities',
        schema,
        question,
        () => undefined,
      ),
      (e) => e.stage === 'report.quantities',
    );
  assert.equal(count, 2);
});

test('a web amount must come from its own explicit paragraph even when the same source is cited twice', () => {
  const claim = '样本收入为100万元';
  const sources = [
    {
      content:
        '[网页 第 1 段]\n样本收入为30万元。\n[网页 第 8 段]\n' + claim + '。',
      metadata: { evidenceType: 'excerpt', url: 'https://example.org' },
    },
  ];
  const receipt = {
    checkedLines: [1],
    problems: [],
    quantities: [
      {
        line: 1,
        claim,
        origin: 'original',
        decimal: '',
        unit: '',
        stepId: '',
        sources: [{ sourceIndex: 1, page: 0, quote: claim }],
      },
    ],
  };
  const check = (id) =>
    quantityIssue(
      receipt,
      '',
      position(claim + '。[1]（网页第 ' + id + ' 段）[1]'),
      sources,
    );
  assert.equal(check('8'), undefined);
  for (const id of ['1', '1、3', '八', '1—8'])
    assert.match(check(id), /explicitly cited web paragraphs/);
  assert.deepEqual(scanCitations('文件[1](网页第2段.pdf)'), []);
});

test('a misplaced quantity gets a unique line hint without changing the review', () => {
  const quote = '盈利同比下降一成';
  const report = {
    problems: [quote],
    findings: [{ quote, line: 1, reason: '缺少引文' }],
    quantities: [
      {
        claim: quote,
        line: 1,
        origin: 'original',
        decimal: '',
        unit: '',
        stepId: '',
        sources: [],
      },
    ],
    checkedLines: [1, 3, 5],
  };
  const text = '概述\n\n' + quote + '。\n\n';
  const message = quantityIssue(report, '', text + '其他内容', []);
  assert.match(message, /problems.*occurs on line 3/);
  assert.match(message, /quantities.*occurs on line 3/);
  assert.ok(!message.includes(quote));
  assert.equal(report.findings[0].line, 1);
  assert.equal(report.quantities[0].line, 1);
  const repeated = quantityIssue(report, '', text + quote, []);
  assert.ok(repeated);
  assert.doesNotMatch(repeated, /occurs on line/);
});

test('only a verbatim opening H1 adjacent to the assigned H2 may be deduplicated', () => {
  const title = '恢复原因';
  const section = '## 恢复原因\n\n两种干预同时发生，尚不能单独归因[1]。';
  const pair = '# 恢复原因\n\n' + section;
  assert.equal(withoutDuplicateTitle(pair, title), section);
  assert.deepEqual(outlineIssues(section, [title], [title]), []);
  assert.equal(withoutDuplicateTitle(pair, '其他'), pair);
  for (const prefix of [
    '# 恢复原因及验证',
    '## 恢复原因',
    '# 恢复原因\n\n独立前言。',
    '# 恢复原因[1]',
  ]) {
    const text = prefix + '\n\n' + section;
    assert.equal(withoutDuplicateTitle(text, title), text);
  }
  assert.ok(outlineIssues(section + '\n\n' + section, [title], [title]).length);
});

test('unpaged reports reject fabricated original page labels during corrections', () => {
  const web = [
    {
      content: '来自网页。',
      metadata: { evidenceType: 'excerpt', url: 'https://example.org' },
    },
  ];
  const pdf = [
    {
      content: '[PDF 第 1 页]\n来自原页。',
      metadata: { evidenceType: 'excerpt', page: 1 },
    },
  ];
  const text = '来自原文[1]（原文第1页）。';
  assert.match(citationGuidance(web), /unpaged/);
  assert.match(citationGuidance(pdf), /explicit physical page/);
  assert.equal(scanCitations(text)[0].page, 1);
  assert.ok(citationIssues(text, web).length);
  assert.deepEqual(citationIssues(text, pdf), []);
  assert.deepEqual(citationIssues('来自网页[1]（网页第1段）。', web), []);
  assert.equal(scanCitations('附录[1](原文第1页.pdf)').length, 0);
});

test('editor retries keep original private anchors even after the verifier expands them', async () => {
  const original = { quote: '@q2', claim: '@m5' };
  let calls = 0;
  const llm = {
    modelId: 'gpt-4o',
    async generateObject({ messages }) {
      if (++calls === 2)
        assert.deepEqual(JSON.parse(messages.at(-2).content), original);
      return { ...original };
    },
  };
  const answer = await researchObject(
    llm,
    'report.editor',
    z.strictObject({ quote: z.string(), claim: z.string() }),
    question,
    (r) => {
      r.claim = '正文摘录';
      r.quote = '原文摘录';
      return calls === 1 ? 'check another row' : undefined;
    },
  );
  assert.equal(answer.claim, '正文摘录');
  assert.equal(calls, 2);
});
