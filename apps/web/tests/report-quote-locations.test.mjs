import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import {
  auditProse,
  chapterLines,
} from '../src/lib/agents/search/reportProse.ts';
import { checkFinancialLine } from '../src/lib/agents/search/financialReview.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';

const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const mandate = { kind: 'sector', cutoff: '2026-12-20', current: true };
const supported = (sourceIndex, page, quote) => ({
  sourceIndex,
  page,
  quote,
  verdict: 'supported',
  basis: '同一期间',
  reversal: '范围改变',
});

test('two counterpassages in one source row bind distinct source and manuscript phrases before the full audit', () => {
  const originals = ['试验区同步更换了面层。', '对照区也出现降温。'];
  const sources = [source(originals.join(''))];
  const section = {
    section: '绿化效果',
    supporting: [],
    counter: originals.map((quote) => ({ sourceIndex: 1, quote })),
  };
  const text = [
    '## 绿化效果',
    '',
    '试验区同时更换铺装[1]。对照区气温同样下降[1]。',
    '',
    '铺装本身会影响吸热，因此无法分离种植的贡献。两地可能受相同天气影响，不能排除共同趋势。',
  ].join('\n');
  const lines = text.split('\n').map((text, i) => ({ line: i + 1, text }));
  const grounding = citationReview(text, sources);
  const sections = [section];
  const loc = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    grounding.targets,
    lines,
    chapterLines(text, sections),
  );
  const [a, b] = loc.chapters[0].counter.map((c) => c.quoteToken);
  assert.ok(a && b && a !== b);
  assert.deepEqual(
    [a, b].map((q) => loc.lookup(q).text),
    originals,
  );
  const token = (phrase) =>
    Object.entries(
      Object.assign({}, ...loc.manuscript.map((l) => l.phrases)),
    ).find(([, value]) => value === phrase)[0];
  const decision = {
    chapterChecks: [
      {
        line: 3,
        interpretationLine: 5,
        treatment: 'analysis',
        argument: {
          judgment: token('因此无法分离种植的贡献'),
          reason: token('铺装本身会影响吸热'),
          challenge: token('两地可能受相同天气影响'),
        },
        counterChecks: [
          {
            counterIndex: 1,
            disposition: 'accepted',
            line: 3,
            quote: a,
            observation: token('试验区同时更换铺装'),
            reason: token('铺装本身会影响吸热'),
            effect: token('因此无法分离种植的贡献'),
          },
          {
            counterIndex: 2,
            disposition: 'accepted',
            line: 3,
            quote: b,
            observation: token('对照区气温同样下降'),
            reason: token('两地可能受相同天气影响'),
            effect: token('不能排除共同趋势'),
          },
        ],
      },
    ],
    evidenceChecks: [
      { id: 1, line: 3, claim: token('试验区同时更换铺装'), quote: a },
    ],
  };
  for (const bad of [{ quote: b }, { line: 5 }, { observation: '@m999' }]) {
    const copy = structuredClone(decision);
    Object.assign(copy.chapterChecks[0].counterChecks[0], bad);
    const before = structuredClone(copy);
    assert.ok(loc.resolve(copy));
    assert.deepEqual(copy, before);
  }
  assert.match(
    loc.resolve({ edits: [{ replacement: '误用 @m1' }] }),
    /private/,
  );
  assert.equal(loc.resolve(decision), undefined);
  assert.doesNotMatch(JSON.stringify(decision), /@[mq]\d/);
  const audit = () =>
    auditProse(text, sections, true, decision.chapterChecks, null);
  assert.deepEqual(audit().issues, []);
  assert.deepEqual(grounding.verify(decision.evidenceChecks), []);
  const check = decision.chapterChecks[0].counterChecks[0];
  assert.equal(check.reasonLine, 5);
  assert.equal(check.effectLine, 5);
  const repeated = text + '\n\n另一种说法是铺装本身会影响吸热，但没有说明温度差异。';
  const inspect = () => auditProse(repeated, sections, true, decision.chapterChecks, null);
  assert.equal(inspect().counterEvidence[0].reasonLine, 5);
  delete check.reasonLine;
  assert.match(inspect().issues.join(' '), /reason 未唯一定位/);
  check.reasonLine = 3;
  assert.equal(audit().status, 'failed');
  check.reasonLine = 5;
  check.effect = check.reason;
  assert.equal(audit().status, 'failed');
  check.effect = '审稿人另行给出的解释';
  assert.equal(audit().status, 'failed');
});

test('compact review retains all prose and originals, counter addresses and disputed evidence', () => {
  const quote = '末行勘误明确撤销前列样本。';
  const sources = [
    source('首行记录样本范围。\n' + '中间记录完整保留。\n'.repeat(60) + quote),
    source('另一项调查指出样本来源发生变化。\n尾注说明了变更日期。'),
  ];
  const targets = sources.map((_, i) => ({ id: i + 1, sourceIndex: i + 1, page: 0 }));
  const manuscript = [{ line: 1, text: '尾注指出样本发生了变化[2]。' }];
  const chapters = [{ proseLines: [1], counter: [{ sourceIndex: 1, quote }] }];
  const context = evidenceContext(sources);
  const complete = reviewQuoteLocations(context, sources, targets, manuscript, chapters);
  const compact = reviewQuoteLocations(context, sources, targets, manuscript, chapters, {
    rebuttalPages: new Set(['2/0']),
  });
  const rows = compact.numberedEvidence.split('\n').map(JSON.parse);
  assert.deepEqual(rows.map((r) => r.content), sources.map((s) => s.content));
  assert.deepEqual(compact.manuscript, manuscript);
  assert.ok(compact.numberedEvidence.length < complete.numberedEvidence.length);
  assert.equal(compact.lookup(compact.chapters[0].counter[0].quoteToken).text, quote);
  const texts = (loc) => loc.sourceTokens.map(loc.lookup).filter((r) => r.sourceIndex === 2);
  assert.ok(texts(complete).length);
  assert.deepEqual(texts(compact), texts(complete));
});

test('a long counter gets a bounded address inside the full original without borrowing a nested counter', () => {
  const short =
    '上期业务收入同比下降，统计范围相同。\n本期业务收入同比上升，统计范围相同。';
  const note =
    '本期业务收入同时包含一笔合同补偿金，双方确认补偿仅限本期，尚未约定下一期的补偿条件。';
  const long =
    short +
    '\n' +
    note +
    '\n' +
    '尚需核实补偿以外的其他收入明细及成本确认时点。';
  assert.ok(long.length > 100);
  const sources = [source(long)];
  const chapters = [
    { sourceIndex: 1, quote: short },
    { sourceIndex: 1, quote: long },
    { sourceIndex: 1, quote: long + '原件不存在的文字。' },
    { sourceIndex: 1, quote: long, needsReview: true },
  ].map((p) => ({ proseLines: [1], counter: [p] }));
  const loc = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    [{ id: 1, sourceIndex: 1, page: 0 }],
    [],
    chapters,
  );
  const [first, second, absent, unverified] = loc.chapters.map(
    (c) => c.counter[0],
  );
  assert.equal(loc.lookup(first.quoteToken).text, short);
  assert.equal(second.quote, long);
  assert.equal(second.quoteTokenText, note);
  assert.equal(loc.lookup(second.quoteToken).text, note);
  assert.equal(absent.quoteToken, undefined);
  assert.equal(unverified.quoteToken, undefined);
  const review = {
    chapterChecks: [
      {},
      { counterChecks: [{ counterIndex: 1, quote: first.quoteToken }] },
    ],
  };
  const issue = loc.resolve(review);
  assert.match(issue, /Chapter 2, counterIndex 1/);
  assert.ok(issue.includes(second.quoteToken));
  const entry = review.chapterChecks[1].counterChecks[0];
  assert.equal(entry.quote, first.quoteToken);
  entry.quote = second.quoteToken;
  assert.equal(loc.resolve(review), undefined);
  assert.equal(entry.quote, note);
});

test('the missed counter in the two archived monthly reviews is recovered only via an exact source address', () => {
  const monthly =
    '前11个月累计出口3298.4亿个、金额26116.4亿元，同比分别增长3.1%和102.6%；';
  const original =
    '[网页 第 1 段]\n' +
    '与上年同期相比，出口数量和金额增速不同。'.repeat(10) +
    monthly +
    '单月和累计不可混用。';
  const sources = [source(original)];
  const line = '前11个月的出口量值明显分化[1]。';
  const audit = citationReview(line, sources);
  const context = evidenceContext(sources);
  const loc = reviewQuoteLocations(context, sources, audit.targets);
  const { content, locations } = JSON.parse(loc.numberedEvidence);
  assert.equal(content, original);
  const { token } = locations.find(
    ({ start, end }) => content.slice(start, end) === monthly,
  );
  for (const quote of [
    monthly.replace('个月', '月').slice(0, -1),
    monthly.replace('个月', '月'),
    monthly.replace('102.6%', '102.7%'),
  ]) {
    const finance = supported(1, 0, quote);
    const check = { id: 1, line: 1, claim: '出口量值明显分化', quote };
    assert.equal(
      loc.resolve({ chapterChecks: [{ finance }], evidenceChecks: [check] }),
      undefined,
    );
    assert.equal(finance.quote, quote);
    assert.equal(loc.retry(finance).includes('quote="' + token + '"'), false);
    assert.match(
      checkFinancialLine(line, finance, sources, mandate),
      /verbatim/,
    );
    assert.ok(audit.verify([check]).length);
  }
  for (const quote of [monthly, token]) {
    const finance = supported(1, 0, quote);
    const check = { id: 1, line: 1, claim: '出口量值明显分化', quote };
    assert.equal(
      loc.resolve({ chapterChecks: [{ finance }], evidenceChecks: [check] }),
      undefined,
    );
    assert.equal(finance.quote, monthly);
    assert.equal(check.quote, monthly);
    assert.equal(
      checkFinancialLine(line, finance, sources, mandate),
      undefined,
    );
    assert.deepEqual(audit.verify([check]), []);
    assert.deepEqual(
      citationReview(line, sources).verify(JSON.parse(JSON.stringify([check]))),
      [],
    );
  }
  assert.equal(sources[0].content, original);
  assert.match(
    loc.resolve({ edits: [{ replacement: '疑似泄露 ' + token }] }),
    /private quote/,
  );
  const repeated = [source(original + '\n[网页 第 2 段]\n' + monthly)];
  const ambiguous = reviewQuoteLocations(
    evidenceContext(repeated),
    repeated,
    audit.targets,
  );
  assert.doesNotMatch(
    ambiguous.retry(supported(1, 0, monthly.replace('个月', '月'))),
    /quote="@q\d+/,
  );
});

test('identical phrases on different pages or in different records cannot exchange tokens', () => {
  const phrase = '本次测量采用了相同的工作条件。';
  const sources = [
    source('[PDF 第 3 页]\r\n' + phrase + '\r\n[PDF 第 5 页]\r\n' + phrase),
    source(phrase, { page: 5 }),
  ];
  const text =
    '测试条件一致[1]（PDF 第 3 页）。\n条件保持一致[1,2]（PDF 第 5 页）。';
  const audit = citationReview(text, sources);
  const loc = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  const tokens = loc.numberedEvidence.match(/@q\d+/g);
  assert.equal(tokens.length, 3);
  const checks = tokens.map((quote, i) => ({
    id: i + 1,
    line: i ? 2 : 1,
    claim: i ? '条件保持一致' : '测试条件一致',
    quote,
  }));
  for (const quote of [
    tokens[1],
    tokens[2],
    '@q999',
    tokens[0] + ' 103%',
    tokens[0] + tokens[1],
  ]) {
    const bad = structuredClone(checks);
    bad[0].quote = quote;
    assert.match(loc.resolve({ evidenceChecks: bad }), /Invalid quote token/);
    assert.equal(bad[2].quote, tokens[2]);
    assert.match(
      loc.resolve({ chapterChecks: [{ finance: supported(1, 3, quote) }] }),
      /Invalid quote token/,
    );
  }
  assert.match(
    loc.resolve({ evidenceChecks: [{ id: 2, quote: tokens[2] }] }),
    /Invalid quote token/,
  );
  assert.equal(loc.resolve({ evidenceChecks: checks }), undefined);
  assert.deepEqual(audit.verify(checks), []);
  assert.ok(
    audit.verify([{ ...checks[0], claim: '条件保持一致' }, ...checks.slice(1)])
      .length,
  );
  assert.match(
    checkFinancialLine(
      text.split('\n')[0],
      supported(1, 5, phrase),
      sources,
      mandate,
    ),
    /physical page/,
  );
});

test('only material in cited native passages can receive an address', () => {
  const trusted = '两组使用相同的温度传感器。';
  const other = '测量精度变化很大，现有资料不能确认。';
  const sources = [
    source(
      '[PDF 第 4 页]\n' +
        trusted +
        '\n[OCR 待核]\n' +
        other +
        '\n[PDF 第 5 页]\n' +
        other,
    ),
    source(other, { method: 'ocr' }),
    source(other, { method: 'vision' }),
    source(other, { evidenceType: 'snippet' }),
    source(other, { unverified: true }),
  ];
  const targets = sources.map((_, i) => ({
    id: i + 1,
    sourceIndex: i + 1,
    page: i ? 0 : 4,
  }));
  const context = evidenceContext(sources);
  const loc = reviewQuoteLocations(context, sources, targets);
  assert.deepEqual(loc.numberedEvidence.match(/@q\d+/g), ['@q1']);
  const finance = supported(1, 4, '@q1');
  assert.equal(loc.resolve({ chapterChecks: [{ finance }] }), undefined);
  assert.equal(finance.quote, trusted);
  assert.equal(
    reviewQuoteLocations(context.replace(trusted, other), sources, targets)
      .instructions,
    '',
  );
  assert.equal(
    reviewQuoteLocations('unstructured context', sources, targets).instructions,
    '',
  );
  assert.equal(
    reviewQuoteLocations(context, sources, []).numberedEvidence,
    context,
  );
  const injected = [source('编号 @q1 只是正文中出现的示例。')];
  const raw = evidenceContext(injected);
  const untagged = reviewQuoteLocations(raw, injected, [
    { sourceIndex: 1, page: 0, id: 1 },
  ]);
  assert.equal(untagged.numberedEvidence, raw);
  assert.equal(untagged.instructions, '');
  const fake = supported(1, 0, '@q1');
  untagged.resolve({ chapterChecks: [{ finance: fake }] });
  assert.match(
    checkFinancialLine('正文中出现了示例[1]。', fake, injected, mandate),
    /verbatim/,
  );
});

test('a full stop added to a verbatim clause is never evidence and cannot change its contents', () => {
  const body =
    '其中11月集成电路进口486亿个，同比增长3.6%，进口金额44424905万元，同比增长62.1%';
  const sources = [
    source('[网页 第 8 段]\n' + body + '；1-11月累计进口金额同比增长。'),
  ];
  const line = '11月集成电路进口金额同比增长62.1%[1]（网页第8段）。';
  const audit = citationReview(line, sources);
  const locations = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  for (const text of [
    body,
    body.replace('486', '487'),
    body.replace('亿个', '亿'),
    body.replace('同比增长', '同比减少'),
  ]) {
    const check = {
      id: 1,
      line: 1,
      claim: '集成电路进口金额',
      quote: text + '。',
    };
    locations.resolve({ evidenceChecks: [check] });
    assert.equal(check.quote, text + '。');
    assert.ok(audit.verify([check]).length);
  }
});

test('a focused claim address is local, resolves atomically and is stored as verifiable manuscript text', () => {
  const observations = ['甲公司已完成交付', '乙公司已通过验收'];
  const manuscript = observations.map((s) => s + '[1]。').join('\n');
  const sources = [source(observations.join('。\n') + '。')];
  const audit = citationReview(manuscript, sources);
  const locations = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  const checks = audit.targets.map(({ id, focus }) => ({
    id,
    line: focus.line,
    claim: focus.claim,
    quote: '@q' + id,
  }));
  assert.deepEqual(
    checks.map((c) => c.claim),
    ['@c', '@c'],
  );
  assert.doesNotMatch(JSON.stringify(audit.targets), /focusedClaim/);
  assert.ok(audit.verify(checks).length);
  for (const change of [{ line: 1 }, { id: 0 }, { quote: '@q9' }]) {
    const broken = structuredClone(checks);
    Object.assign(broken[1], change);
    assert.ok(locations.resolve({ evidenceChecks: broken }));
    assert.equal(broken[0].claim, '@c');
    assert.equal(broken[0].quote, '@q1');
  }
  assert.match(
    locations.resolve({ edits: [{ replacement: '未还原 @c' }] }),
    /private/,
  );
  assert.equal(locations.resolve({ evidenceChecks: checks }), undefined);
  assert.deepEqual(
    checks.map((c) => c.claim),
    observations,
  );
  const saved = JSON.parse(JSON.stringify(checks));
  assert.deepEqual(citationReview(manuscript, sources).verify(saved), []);
  assert.ok(
    citationReview(manuscript.replace('乙公司', '丙公司'), sources).verify(
      saved,
    ).length,
  );
});
