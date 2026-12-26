import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  composeBlocks,
  continuationOverlap,
  publishedBlocks,
  streamApprovedReport,
} from '../src/lib/agents/search/reportBlocks.ts';
import {
  outlineIssues,
  unfinishedBlock,
} from '../src/lib/agents/search/reportAudit.ts';
import SessionManager from '../src/lib/session.ts';
import { readChatStream, answerText } from '../src/lib/hooks/chatStream.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';
import {
  invalidReport,
  reportDigest,
  verifiedReport,
} from '../src/lib/utils/reportIntegrity.ts';
import { fixtureInput, fixtureBrief } from './research-fixtures.mjs';

const original = process.env.DATA_DIR;
const dir = mkdtempSync(join(tmpdir(), 'vane-blocks-'));
process.env.DATA_DIR = dir;
after(() => {
  if (original === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = original;
  rmSync(dir, { recursive: true, force: true });
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { writeReport } =
  await import('../src/lib/agents/search/reportWriter.ts');
hooks.deregister();

const sources = [
  {
    content: '独立观测记录涵盖几个不同的采样日。',
    metadata: {
      url: 'file_id://test',
      fileName: '观测.txt',
      evidenceType: 'excerpt',
    },
  },
];
function report(streamText, options = {}) {
  const { split = true, disputes = [] } = options;
  const input = fixtureInput({
    followUp: '仅按观测记录撰写一节报告。',
    config: {
      mode: 'quality',
      sources: [],
      fileIds: [],
      systemInstructions: '',
      llm: {
        modelId: 'gpt-6.2-sol',
        generateObject: async () => ({ facts: [], forecast: null }),
        streamText,
      },
    },
    chatHistory: [],
    disputes,
  });
  const brief = fixtureBrief(
    sources,
    { sections: ['观测'], limitations: [] },
    { writing: { split } },
  );
  return writeReport(input, sources, brief);
}
test('check each planned block before later paragraphs can conceal a premature normal stop', async () => {
  for (const [cut, continuation] of [
    ['观测日不同，', '采样结果需要按日期比较[1]。'],
    ['记录列明采样时间[1', ']。'],
    ['观测记录[1]。\n\n~~~text\nfirst', '\n\nsecond\n~~~'],
    ['观测记录[1]。\n\n$$\na = ', 'b\n$$'],
    ['观测记录[1]。\n\n阶段 | 日期\n---- | ----', '\n甲 | 见原表'],
  ]) {
    const first = '## 观测\n\n' + cut;
    const final = '目前证据只适用于该样本[1]。';
    let calls = 0;
    const outcomes = await Array.fromAsync(
      report(async function* ({ messages }) {
        calls++;
        if (calls === 2) {
          assert.equal(messages.at(-2).content, first);
          assert.match(messages.at(-1).content, /Finish that structure/);
        }
        if (calls === 3) {
          assert.equal(messages.at(-2).content, first + continuation);
          assert.match(messages.at(-1).content, /only block 2/);
        }
        yield {
          contentChunk: [first, continuation, final][calls - 1],
          additionalInfo: { finishReason: 'stop' },
        };
      }),
    );
    assert.equal(calls, 3);
    assert.equal(outcomes.length, 1);
    assert.equal(
      outcomes[0].contentChunk,
      first + continuation + '\n\n' + final,
    );
  }
});
test('still unfinished, empty, replayed or invalid Unicode blocks never become public', async () => {
  for (const pieces of [
    ['## 观测\n\n范围[1]，', '对照，'],
    ['## 观测\n\n范围[1]，', '\n\n新段落[1]。'],
    ['## 观测\n\n第一个观测[1', '另一个观测[1]。'],
    ['## 观测\n\n范围[1]（PDF 第 3 页', '其他来源。'],
    ['## 观测\n\n日期 | 项目\n--- | ---', '\n\n新段落[1]。'],
    ['## 观测\n\n范围[1]，', ''],
    ['## 观测\n\n范围[1]，', '## 观测\n\n范围[1]，'],
    ['## 观测\n\n范围[1]。\ud840'],
  ]) {
    let n = 0;
    const out = report(async function* () {
      yield {
        contentChunk: pieces[n++],
        additionalInfo: { finishReason: 'stop' },
      };
    });
    await assert.rejects(out.next(), /generation incomplete/);
    assert.equal(n, pieces.length);
  }
  for (const text of [
    '正常结尾[1]',
    '引用符号 `$$`',
    '样本[1]。\n~~~text\n，\n~~~',
    '$$a=b$$',
    '\\[a=b\\]',
  ])
    assert.equal(unfinishedBlock(text), undefined);
  for (const text of [
    '结论还取决于，',
    '引用缺失[1、',
    '漏写页码[1]（PDF 第 3 页',
    '样本[1]。\n\\[a=b',
    '样本[1]。\n~~~text\n未完成',
  ])
    assert.ok(outlineIssues(text, [], []).length);
});
test('length continuations recognize a short complete replay without dropping a fresh qualification', async () => {
  const lead = '## 观测\n\n观测期有限[1]。';
  const tail = '尚待复核。';
  const qualification = '缺失年度不能作为零值[1]。';
  let n = 0;
  const outcomes = await Array.fromAsync(
    report(
      async function* () {
        yield {
          contentChunk: ++n === 1 ? lead + tail : tail + qualification,
          additionalInfo: { finishReason: n === 1 ? 'length' : 'stop' },
        };
      },
      { split: false },
    ),
  );
  assert.equal(outcomes[0].contentChunk, lead + tail + qualification);
  for (const prefix of ['10', '[1]', 'ing', '1.20', '面积'])
    assert.equal(continuationOverlap('x' + prefix, prefix + '后续'), 0);
});
test('the writer receives every disputed item when revising a long chapter', async () => {
  const disputes = Array.from({ length: 31 }, (_, i) => '观测项' + (100 + i));
  let n = 0;
  const answer = '## 观测\n\n现有记录只说明日期不同[1]。';
  const stream = report(
    async function* ({ messages }) {
      if (++n === 2) {
        const instruction = messages.at(-1).content;
        const reported = instruction
          .split('Verification issues: ')[1]
          .split('\n')[0];
        for (const item of disputes) assert.ok(reported.includes(item), item);
      }
      yield {
        contentChunk:
          n === 1
            ? '## 观测\n\n' + disputes.map((s) => s + '[1]。').join('\n')
            : answer,
      };
    },
    { split: false, disputes },
  );
  assert.equal((await stream.next()).value.contentChunk, answer);
  assert.equal(n, 2);
});

test('a long report survives block assembly, UTF-8 disconnect, session replay and Markdown export unchanged', async (t) => {
  const paragraphs = Array.from(
    { length: 380 },
    (_, i) =>
      '区域𠮷' +
      i +
      '的观测只适用于这个季节。 [1] 仍需核实天气、海拔和对照时段。',
  );
  const table =
    '地形 | 观测范围\r\n--- | ---\r\n' +
    Array.from(
      { length: 91 },
      (_, i) => '河谷 | 临近地区样本' + i + '[1]。',
    ).join('\r\n');
  const code = '~~~text\r\n示例 [4]\r\n\r\n## 不是新标题\r\n~~~';
  const formula = '$$a = b\r\n\r\n+ c$$';
  const tail = '待复核。';
  const parts = [
    '## 比较\r\n\r\n' + paragraphs.slice(0, 100).join('') + '\n\n' + tail,
    paragraphs.slice(100, 200).join('') + '\r\n\r\n' + table,
    [code, formula, paragraphs.slice(200, 310).join('')].join('\r\n\r\n'),
    paragraphs.slice(310).join('') + '\n\n新增限定条件不应遗漏[1]。',
  ];
  const joins = [];
  const text = await composeBlocks(
    [],
    parts.length,
    async (turn, index) => {
      if (index > 1)
        assert.equal(
          turn.at(-2).content,
          parts.slice(0, index - 1).join('\n\n'),
        );
      return (index === 2 ? tail + '\r\n\r\n' : '') + parts[index - 1];
    },
    (detail) => joins.push(detail),
  );
  assert.equal(text, parts.join('\n\n'));
  assert.ok(text.length > 10000);
  assert.equal(joins.at(-1).after, text.length);
  for (const join of joins) {
    assert.equal(join.generated, join.repeated + join.added);
    assert.equal(join.after, join.before + (join.before ? 2 : 0) + join.added);
  }
  const blocks = publishedBlocks(text);
  assert.equal(blocks.join(''), text);
  assert.ok(blocks.length > 5);
  assert.equal(
    blocks.some((b) => /^\s*\[1\]/.test(b)),
    false,
  );
  for (const protectedBlock of [table, code, formula])
    assert.ok(blocks.some((b) => b.includes(protectedBlock)));
  const review = '全文已复核';
  const digest = reportDigest(text, sources, review);
  async function* writer() {
    yield {
      contentChunk: text,
      toolCallChunk: [],
      additionalInfo: { reportReview: review, reportDigest: digest },
    };
  }
  const chunks = await Array.fromAsync(streamApprovedReport(writer()));
  const session = new SessionManager();
  const { signal } = new AbortController();
  const live = session.chatResponse(signal);
  const refs = {
    id: 'files',
    type: 'source',
    data: sources,
    requiresReview: true,
  };
  session.emitBlock(refs);
  await session.streamText(chunks);
  session.emit('end', {});
  const wire = Buffer.from(await live.arrayBuffer());
  const frameStart = wire.indexOf('"updateBlock"');
  const cutoff = wire.indexOf('𠮷', frameStart);
  assert.ok(cutoff > frameStart && frameStart > 0);
  const interrupted = new Response(wire.subarray(0, cutoff + 2), {
    headers: live.headers,
  });
  const reconnect = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, '/api/reconnect/' + session.id);
    return session.chatResponse(init.signal);
  });
  const snapshots = [];
  const final = await readChatStream(
    interrupted,
    [],
    (v) => snapshots.push(answerText(v)),
    () => {},
    undefined,
    signal,
    'deepResearch',
  );
  assert.equal(reconnect.mock.callCount(), 1);
  assert.ok(snapshots.some((s) => s === blocks[0]));
  assert.ok(snapshots.every((s) => text.startsWith(s)));
  assert.deepEqual(final, session.getAllBlocks());
  const verified = verifiedReport(final);
  assert.equal(verified.text, text);
  assert.equal(verified.review.digest, digest);
  assert.equal(
    reportMarkdown(verified.text, verified.sources).split('\n\n---\n')[0],
    text,
  );
  for (const lost of [0, 1, chunks.length - 1]) {
    const broken = new SessionManager();
    broken.emitBlock(refs);
    await assert.rejects(
      broken.streamText(chunks.filter((_, i) => i !== lost)),
      /verification failed/,
    );
    assert.equal(verifiedReport(broken.getAllBlocks()), undefined);
  }
});

test('a matching review cannot release a report the privacy filter would shorten', async () => {
  const start = '## 观测\n\n' + '采样日不同[1]。'.repeat(300);
  const end = '\n\n## 结论\n\n保留末章[1]。';
  const review = '全文已复核';
  function fixture(middle) {
    const text = start + '\n\n' + middle + end;
    const digest = reportDigest(text, sources, review);
    const saved = [
      { id: 'refs', type: 'source', requiresReview: true, data: sources },
      { id: 'body', type: 'text', data: text },
      { id: 'review', type: 'reportReview', data: review, digest },
    ];
    async function* writer() {
      yield {
        contentChunk: text,
        toolCallChunk: [],
        additionalInfo: { reportReview: review, reportDigest: digest },
      };
    }
    return { saved, text, stream: streamApprovedReport(writer()) };
  }
  for (const hidden of [
    '<think>未闭合',
    '<THINK reason="sample">隐藏段落</THINK>',
    '<think>隐藏\n\n## 分段\n\n仍不可见</think>',
    '$20 <think>不能用货币符号隐藏控制标签</think> $',
    '$\\text{<think>}+<think>仍须隐藏</think>$',
    '$\\text{<think>}隐藏信息</think>$',
  ]) {
    const { saved, stream } = fixture(hidden);
    await assert.rejects(stream.next(), /verification failed/);
    assert.equal(verifiedReport(saved), undefined);
    assert.equal(invalidReport(saved, 'balanced'), true);
    const frames = saved.map((block) => ({ type: 'block', block }));
    frames.push({
      type: 'messageEnd',
      textLengths: [{ id: 'body', length: saved[1].data.length }],
    });
    await assert.rejects(
      readChatStream(
        new Response(frames.map((row) => JSON.stringify(row)).join('\n')),
        [],
        () => {},
        () => {},
      ),
      /终审版本不符/,
    );
  }
  for (const example of [
    '~~~html\n<think>示例\n~~~',
    '`<think>`',
    '\\(\\text{<think>}\\)',
    '$\\text{<think>}$',
    '\\[' + 'a+'.repeat(1800) + '\\text{<think>}\\]',
    '$$\\text{<think>}$$',
  ]) {
    const { saved, stream, text } = fixture(example);
    const frames = await Array.fromAsync(stream);
    assert.ok(frames.length > 1);
    assert.equal(frames.map((row) => row.contentChunk).join(''), text);
    assert.equal(verifiedReport(saved).text, text);
    assert.ok(reportMarkdown(text, sources).includes(example));
  }
});

test('a malformed row at the start of the next block cannot escape column review', async () => {
  const table = '|地点|记录|日期|\n|---|---|---|\n|甲|小雨|昨天|';
  for (const row of ['|乙|晴|', '|乙|', '|乙|晴|今天|多出一栏|']) {
    const next = row + '\n|丙|阴|明天|\n\n观测期有限。';
    const result = await composeBlocks([], 2, async (_, n) => n === 1 ? table : next);
    assert.equal(result, table + '\n' + next);
    assert.match(outlineIssues(result, [], []).join(' '), /Misaligned table rows on lines 4/);
  }
});

test('a continued table keeps its headers but an adjacent table retains its own', async () => {
  const rows = [
    '## 观测\r\n\r\n|地点|描述|\r\n|---|---|\r\n|平原|记录甲|',
    '|山地|记录乙|\r\n|沿海|记录丙|',
    '|季节|观测|\n|:---|---:|\n|冬季|样本少|',
  ];
  const content = await composeBlocks([], 3, async (turn, n) => {
    if (n === 3)
      assert.equal(turn.at(-2).content, rows.slice(0, 2).join('\r\n'));
    return rows[n - 1];
  });
  assert.equal(content, rows[0] + '\r\n' + rows[1] + '\n\n' + rows[2]);
  const literal = '~~~text\n[[RESEARCH 1 1 Example]]\n~~~';
  const command = '[[RESEARCH 1 1 Actual]]';
  const protectedExample = await composeBlocks([], 2, async (turn, n) => {
    if (n === 1) return literal + '\n' + command;
    assert.equal(turn.at(-2).content, literal);
    return '实际限制。';
  });
  assert.equal(protectedExample, [literal, '实际限制。', command].join('\n\n'));
});

test('a streamed output limit alias reaches the private continuation without losing a partial citation', async (t) => {
  const { default: OpenAILLM } =
    await import('../src/lib/models/providers/openai/openaiLLM.ts');
  const llm = new OpenAILLM({ apiKey: 'fixture-only', model: 'gpt-6.2-sol' });
  const parts = [
    ['## 观测\n\n记录显示采样日期不同[1', 'max_output_tokens'],
    [']。', 'stop'],
  ];
  let turn = 0;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    if (turn) assert.equal(messages.at(-2).content, parts[0][0]);
    const [content, finish_reason] = parts[turn++];
    const choices = [{ index: 0, delta: { content }, finish_reason }];
    return new Response('data: ' + JSON.stringify({ choices }) + '\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const output = await Array.fromAsync(
    report(llm.streamText.bind(llm), { split: false }),
  );
  assert.equal(turn, 2);
  assert.equal(output[0].contentChunk, parts[0][0] + parts[1][0]);
});
