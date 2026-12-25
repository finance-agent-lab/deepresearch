import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zodResponseFormat } from 'openai/helpers/zod';
import { validateDesign } from '../src/lib/agents/search/reportDesign.ts';
import {
  followupFor,
  localReading,
  readRequests,
} from '../src/lib/agents/search/reportFollowup.ts';
import {
  chapterFocus,
  focusEvidence,
} from '../src/lib/agents/search/reportFocus.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';
import { figurePassages } from '../src/lib/agents/search/reportFigures.ts';
import { readReportEvidence } from '../src/lib/agents/search/researcher/actions/search/originals.ts';
const root = mkdtempSync(join(tmpdir(), 'vane-reopen-'));
const prior = process.env.DATA_DIR;
process.env.DATA_DIR = root;
after(() => {
  if (prior === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prior;
  rmSync(root, { recursive: true, force: true });
});
const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    if (
      s.startsWith('./') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
const { researchReport, validateCoverage } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { prepareAnswer } = await import('../src/lib/agents/search/answer.ts');
hooks.deregister();
const first = '路面观测比较了同一时段遮阴区与无遮阴区的表面温度。';
const extra = '传感器另外测量了同一街段的风速，林下的风速较低。';
const url = 'https://example.org/log';
const source = (content, index = 0) => ({
  content,
  metadata: {
    url: index ? url + '/' + index : url,
    title: '成对观测记录',
    evidenceType: 'excerpt',
    query: '道路 温度',
  },
});
const chapter = {
  question: '什么能证明降温？',
  comparison: '同一街区',
  alternative: '风向不同',
  evidence: '传感器风速对照',
  query: '公园 降温',
};
const plan = {
  sections: ['路面温度'],
  topic: '路树',
  market: '道路 温度',
  industry: '传感器 风速',
  checks: [],
  filings: [],
  forecastRequested: false,
  design: {
    question: '树荫的作用如何测量？',
    scope: '同一街区',
    method: 'empirical',
    chapters: [chapter],
  },
};
function request(llm, followUp = '## 路面温度\n纯文字') {
  return {
    config: {
      llm,
      deepResearch: true,
      mode: 'quality',
      sources: ['web'],
      fileIds: [],
      systemInstructions: '',
    },
    followUp,
    chatHistory: [],
  };
}
const review = {
  coverage: [
    { sectionIndex: 1, sourceIndex: 1, quote: first, gap: '缺少风速' },
  ],
  queries: [],
};
const result = (results) => ({ type: 'search_results', results });
const session = () => ({ emitBlock() {} });
test('renumbering observations cannot conceal a repeated investigation', () => {
  const headings = ['收入', '竞争', '市场', '增长'];
  const design = {
    ...plan.design,
    chapters: headings.map((question, i) => ({
      ...chapter,
      question,
      evidence: '年报第' + (i + 1) + '项',
    })),
  };
  assert.match(
    validateDesign(
      design,
      headings,
      '行业研究',
      () => false,
      () => true,
    ),
    /same comparison/,
  );
});
test('adapt a generated outline to evidence, preserve chapter indices and label a repeated lead', async () => {
  const names = ['实测', '基准', '机制', '外推'];
  const chapters = names.map((question, i) => ({
    ...chapter,
    question,
    query: '温度 街道 ' + i,
  }));
  const generated = {
    ...plan,
    sections: names,
    design: { ...plan.design, chapters },
  };
  const rec = {
    coverage: names.map((_, i) => ({
      ...review.coverage[0],
      sectionIndex: i + 1,
      gap: '',
    })),
    queries: [],
    revisions: [
      {
        sectionIndex: 1,
        heading: '海外钢材进口',
        chapter: {
          ...chapters[0],
          question: '钢材进口量如何变化',
          query: '钢材 进口 需求',
        },
      },
      {
        sectionIndex: 3,
        heading: '风速差异',
        chapter: { ...chapters[2], question: '林下风速如何影响判断' },
      },
    ],
  };
  const llm = {
    async generateObject({ schema }) {
      assert.doesNotThrow(() => zodResponseFormat(schema, 'output'));
      return schema.shape.coverage ? rec : generated;
    },
  };
  const { report } = await researchReport(
    session(),
    request(llm, '分析路树降温的依据'),
    async () => result([source(first)]),
  );
  assert.deepEqual(report.sections, ['实测', '基准', '风速差异', '外推']);
  assert.equal(
    report.design.chapters[2].question,
    rec.revisions[1].chapter.question,
  );
  assert.match(report.sectionEvidence[2].gap, /缺少独立/);
});
test('deep writer reopens a complete original within a links-only task and verifies the revision against the new stable ID', async () => {
  const job = session();
  let reads = 0,
    drafts = 0,
    updates = 0;
  const llm = {
    async generateObject({ messages, schema }) {
      if (schema.shape.sections) return plan;
      if (schema.shape.coverage) return review;
      if (schema.shape.synthesis)
        return {
          facts: [
            {
              subject: '道路',
              metric: '地表温度',
              sourceIndex: 1,
              passageIndex: 1,
              sectionIndex: 1,
              role: 'supporting',
            },
          ],
          forecast: null,
          synthesis: {
            answer: '区分热暴露和表面温度',
            tension: '两个终点不同',
            chapters: [
              {
                sectionIndex: 1,
                finding: '配对记录',
                explanation: '遮阴',
                challenge: '材料差异',
                implication: '另需行人测量',
                sourceIndices: [1],
              },
            ],
          },
        };
      const req = JSON.parse(messages[1].content);
      assert.ok(req.numberedEvidence.includes('林下的风速较低'));
      return {
        integration: null,
        contrast: null,
        evidenceChecks: [
          {
            id: 1,
            line: 3,
            claim: '同一时段有树荫与没有树荫的区域配对',
            quote: first,
          },
          { id: 2, line: 3, claim: '林下的风速较低', quote: extra },
        ],
        chapterChecks: [
          {
            argument: {
              judgment: '不能把它直接解释为行人体感改善',
              reason: '行人实际承受的热量还取决于周围气流和湿度',
              challenge: '不能排除测点材质的差异',
            },
            line: 3,
            finding: '配对',
            limitation: '样本',
            interpretation: '不能外推',
            treatment: 'analysis',
            interpretationLine: 5,
          },
        ],
        blockers: [],
        notes: ['复核终点'],
        edits: [],
      };
    },
    async *streamText({ messages }) {
      drafts++;
      if (drafts === 1) {
        assert.ok(!messages[0].content.includes(extra));
        yield {
          contentChunk:
            '## 路面温度\n\n地表温度可以同时比较，但缺少风速[1]。\n\n[[RESEARCH 1 1 传感器 林下 风速]]',
        };
        return;
      }
      assert.ok(messages[0].content.includes(extra));
      assert.ok(messages[0].content.includes('"index":2'));
      yield {
        contentChunk: [
          '## 路面温度',
          '测量对象是地表温度。记录将同一时段有树荫与没有树荫的区域配对[1]。林下的风速较低[2]。比较时间一致可以减少日照随时段变化带来的干扰，不能排除测点材质的差异。',
          '即使两处路面受热程度不同，也不能把它直接解释为行人体感改善。树冠会改变入射辐射，行人实际承受的热量还取决于周围气流和湿度。若要区分这些解释，应同步测量同高度的辐射与风速，比较植树前后相似街段的变动。',
        ].join('\n\n'),
      };
    },
  };
  const input = {
    ...request(llm, '## 路面温度\n纯文字，仅参考以下链接 ' + url),
    onReportSources(s) {
      updates++;
      assert.equal(s.length, 2);
    },
  };
  const research = await researchReport(job, input, async (_, name) => {
    assert.equal(name, 'scrape_url');
    const original = await readReportEvidence(
      job,
      source(first),
      async () => {
        reads++;
        return {
          title: '成对观测记录',
          content:
            first +
            '\n' +
            Array.from(
              { length: 45 },
              (_, i) => '街区' + i + '路面观测记录。'.repeat(24),
            ).join('\n') +
            '\n' +
            extra,
        };
      },
      4000,
      '路面温度',
    );
    assert.ok(!original.content.includes(extra));
    return result([original]);
  });
  const { sources, answerStream } = prepareAnswer(input, research, []);
  const chunks = await Array.fromAsync(answerStream);
  assert.equal(chunks.length, 1);
  assert.match(chunks[0].contentChunk, /林下的风速较低\[2\]/);
  assert.doesNotMatch(chunks[0].contentChunk, /RESEARCH/);
  assert.deepEqual([reads, drafts, updates], [1, 2, 1]);
  assert.deepEqual(research.searchFindings, sources);
  assert.equal(sources[0].metadata.url, sources[1].metadata.url);
});

test('public gap retrieval dispatches only planned keywords, appends novel evidence once and respects the request budget', async () => {
  const calls = [];
  const job = session();
  const llm = {
    async generateObject({ schema }) {
      return schema.shape.coverage ? review : plan;
    },
  };
  const { report, searchFindings } = await researchReport(
    job,
    request(llm),
    async (_, name, args) => {
      assert.equal(name, 'web_search');
      calls.push(args.queries);
      return result([
        args.queries.some((q) => q.includes('公园') && q.includes('风速'))
          ? {
              ...source(extra, 1),
              metadata: {
                ...source(extra, 1).metadata,
                query: args.queries[0],
              },
            }
          : source(first),
      ]);
    },
  );
  const run = followupFor(report);
  const previous = calls.length;
  const need = {
    sectionIndex: 1,
    sourceIndex: 1,
    query: '林下 风速 私密标记甲零',
  };
  assert.deepEqual(
    await run([{ ...need, query: 'token=do_not_send' }], searchFindings),
    [],
  );
  assert.equal(calls.length, previous);
  const added = await run([need], searchFindings);
  assert.equal(calls.length, previous + 1);
  assert.ok(!calls.flat().join('').includes('私密'));
  assert.match(calls.at(-1)[0], /风速/);
  assert.equal(added[0].content, extra);
  assert.deepEqual(await run([need], searchFindings), []);
  assert.deepEqual(
    await run([{ ...need, query: '降温对照' }], [...searchFindings, ...added]),
    [],
  );
  assert.deepEqual(
    await run([{ ...need, query: '降温对照与样本' }], searchFindings),
    [],
  );
  assert.ok(calls.length <= previous + 2);
});
test('a draft cannot create a task capability or send full private text to a search provider', async () => {
  const { requests } = readRequests(
    '## 路面温度\n现有证据不足以回答具体问题[1]，未公开附件信息。',
    plan,
    plan.sections,
    1,
  );
  assert.deepEqual(requests, [
    { sourceIndex: 1, sectionIndex: 1, query: chapter.query },
  ]);
  assert.equal(
    readRequests('初稿\n[[RESEARCH 1 1 风速]]', plan, plan.sections, 1)
      .requests[0].query,
    '风速',
  );
  assert.equal(followupFor(structuredClone(plan)), undefined);
  const input = request(
    {
      async generateObject({ schema }) {
        return schema.shape.coverage ? review : plan;
      },
    },
    '## 路面温度\n仅基于附件，纯文字',
  );
  input.config.fileIds = ['f'];
  const { report } = await researchReport(session(), input, async (_, name) => {
    assert.equal(name, 'uploads_search');
    return result([
      {
        content: first,
        metadata: { url: 'file_id://f', fileId: 'f', evidenceType: 'excerpt' },
      },
    ]);
  });
  assert.equal(followupFor(report), undefined);
});
test('passage windows do not discard a short final qualification or split a decimal', () => {
  const line = '温'.repeat(350) + '123.45度的说法尚未证实。';
  const rows = figurePassages(source(line));
  assert.equal(rows.map((r) => r.text).join(''), line);
  assert.ok(rows.some((r) => r.text.includes('123.45')));
});
test('focused requests preserve whole assigned and conflicting originals, stable numbering and earlier premises', () => {
  const originals = Array.from({ length: 8 }, (_, i) =>
    source('标题' + i + '\n' + '一段材料。'.repeat(190) + i, i),
  );
  originals[5].metadata.evidenceRole = 'conflict';
  const context = evidenceContext(originals);
  const ref = (n) => ({
    sourceIndex: n,
    quote: originals[n - 1].content.slice(0, 20),
  });
  const sections = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
    section: '章' + n,
    gap: '',
    supporting: [ref(n)],
    counter: [],
  }));
  sections[0].supporting.push(ref(3));
  sections[2].counter.push(ref(5));
  const selection = chapterFocus(
    context,
    originals,
    sections,
    [sections[0], sections[2]],
    [2],
    [4],
    '~~~\n误导性数据[3]。\n~~~\n先前论据[3]。',
  );
  assert.deepEqual(
    selection.reserveFor.map((x) => x.section),
    ['章3'],
  );
  assert.deepEqual(
    selection.directory.map((r) => r.index),
    [7],
  );
  assert.deepEqual(selection.earlier, ['先前论据[3]。']);
  const getIds = (c) =>
    c
      .split('\n')
      .map(JSON.parse)
      .map((r) => {
        assert.equal(originals[r.index - 1].content, r.content);
        return r.index;
      });
  assert.deepEqual(getIds(selection.context), [1, 2, 3, 4, 5, 6, 8]);
  assert.deepEqual(
    getIds(focusEvidence(context, [sections[2]], '论据[2]。')),
    [2, 3, 5, 6],
  );
  assert.equal(focusEvidence(context, [], '未知[99]。'), context);
});
test('a repeated quote or unreadable transcription cannot close a second question', () => {
  const rows = [1, 2].map((n) => ({
    sectionIndex: n,
    sourceIndex: n,
    quote: first,
    gap: '',
  }));
  const items = [source(first), source(first, 2)];
  const validate = () =>
    validateCoverage({ coverage: rows }, ['气温', '风速'], items);
  assert.match(validate(), /Section 2.*independent/);
  rows[1].gap = '缺少独立观测';
  assert.equal(validate(), undefined);
  items[0].metadata.unverified = true;
  assert.match(validate(), /Section 1/);
});
test('an unsent candidate is still in the library, and a specified original accepts generic table labels', async () => {
  const job = session();
  const match = '年度数据列出不同测点的风速分布，林下风速较低。';
  const item = await readReportEvidence(
    job,
    source(first, 33),
    async () => ({
      title: '风速记录',
      content:
        first +
        '\n' +
        Array.from(
          { length: 45 },
          (_, i) => '街区' + i + '路面观测记录。'.repeat(24),
        ).join('\n') +
        '\n' +
        match,
    }),
    4000,
    '路面温度',
  );
  assert.ok(!item.content.includes(match));
  const others = Array.from({ length: 32 }, (_, i) => source(first, i));
  const all = [[...others, item]];
  assert.ok(
    localReading(job, others, all, 0, '风速记录', 8500).content.includes(match),
  );
  assert.ok(
    localReading(job, [item], all, 1, '年度 数据', 8500).content.includes(
      match,
    ),
  );
});
test('a supplemental timeout keeps earlier findings, whereas an invalid tool response stops the report', async () => {
  const llm = {
    async generateObject({ schema }) {
      return schema.shape.coverage
        ? structuredClone(review)
        : structuredClone(plan);
    },
  };
  for (const error of [true, false]) {
    let late = false;
    const { report, searchFindings } = await researchReport(
      session(),
      request(llm),
      async () => {
        if (!late) return result([source(first)]);
        if (error) throw new Error('network timeout');
        return result([
          {
            ...source(extra),
            metadata: { ...source(extra).metadata, url: 'file_id://private' },
          },
        ]);
      },
    );
    late = true;
    const lookup = followupFor(report)(
      [{ sectionIndex: 1, sourceIndex: 0, query: '风速 分布' }],
      searchFindings,
    );
    if (error) assert.deepEqual(await lookup, []);
    else await assert.rejects(lookup, /Invalid research action/);
    assert.deepEqual(
      searchFindings.map((r) => r.content),
      [first],
    );
  }
});
test('two consecutive audits of the same lead stop repetitive rounds despite new query wording', async () => {
  let audits = 0,
    calls = 0;
  const llm = {
    async generateObject({ schema }) {
      if (!schema.shape.coverage) return structuredClone(plan);
      audits++;
      return { ...structuredClone(review), queries: ['风速 对照 ' + audits] };
    },
  };
  const { report } = await researchReport(session(), request(llm), async () => {
    calls++;
    return result([source(first)]);
  });
  assert.equal(audits, 3);
  assert.equal(calls, 3);
  assert.equal(report.sectionEvidence[0].gap, '缺少风速');
});
