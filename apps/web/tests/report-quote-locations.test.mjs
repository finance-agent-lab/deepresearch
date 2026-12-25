import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import { checkFinancialLine } from '../src/lib/agents/search/financialReview.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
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
  const display = JSON.parse(loc.numberedEvidence).content;
  assert.equal(display.replace(/@q\d+ /g, ''), original);
  const token = display.match(/(@q\d+) 前11个月累计出口/)[1];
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
    assert.equal(
      loc.retry(finance).includes('quote="' + token + '"'),
      !quote.includes('102.7%'),
    );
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

test('a located source cannot approve a changed number or bypass a reporting cutoff', () => {
  const sources = [
    source('本期营业收入达到1234万元。', { publishedDate: '2026-12-23' }),
  ];
  const line = '本期营业收入达到9234万元[1]。';
  const audit = citationReview(line, sources);
  const loc = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  const finance = supported(1, 0, '@q1');
  assert.equal(loc.resolve({ chapterChecks: [{ finance }] }), undefined);
  assert.match(checkFinancialLine(line, finance, sources, mandate), /截止/);
  assert.deepEqual(createNumberAudit(sources, '报告', true)(line), [
    '9234万元',
  ]);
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
    assert.equal(check.quote, text === body ? body : text + '。');
    assert.equal(audit.verify([check]).length === 0, text === body);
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
