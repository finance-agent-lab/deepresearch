import test from 'node:test';
import assert from 'node:assert/strict';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import { checkFinancialLine } from '../src/lib/agents/search/financialReview.ts';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';
import {
  citedWebParagraphs,
  webParagraphs,
  webParagraphParts,
} from '../src/lib/agents/search/reportWebParagraphs.ts';

const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const first = '东区两家样本企业均接受了第二轮访谈。';
const last = '西区工厂尚未完成新一轮技术验证。';
const sources = [
  source('[网页 第 1 段]\n' + first + '\n[网页 第 8 段]\n' + last),
];
const finance = (quote) => ({
  sourceIndex: 1,
  page: 0,
  verdict: 'supported',
  quote,
  basis: '实测数据',
  reversal: '存在新的结果',
});
const mandate = { kind: 'sector', cutoff: '2026-12-20', current: true };
const claim = '东区企业接受访谈';
const check = (quote) => ({ id: 1, line: 1, claim, quote });

test('literal and indexed source quotes are restricted to the selected web paragraph', () => {
  const line = claim + '[1]（网页第 1 段）。';
  const audit = citationReview(line, sources);
  const loc = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  const { content, locations } = JSON.parse(loc.numberedEvidence);
  const { token } = locations.find((l) =>
    content.slice(l.start, l.end).startsWith('西区'),
  );
  for (const quote of [last, token]) {
    const review = {
      chapterChecks: [{ finance: finance(quote) }],
      evidenceChecks: [check(quote)],
    };
    const rejected = loc.resolve(review);
    if (!rejected) {
      assert.ok(audit.verify(review.evidenceChecks).length);
      assert.ok(
        checkFinancialLine(
          line,
          review.chapterChecks[0].finance,
          sources,
          mandate,
        ),
      );
    }
  }
  assert.deepEqual(audit.verify([check(first)]), []);
  assert.ok(audit.verify([{ ...check(first), claim: '网页第 1 段' }]).length);
  assert.ok(
    checkFinancialLine(
      line + '资料仍来自同一报道[1]。',
      finance(last),
      sources,
      mandate,
    ),
  );
  assert.equal(
    checkFinancialLine(line, finance(first), sources, mandate),
    undefined,
  );
  const plain = claim + '[1]。';
  assert.deepEqual(citationReview(plain, sources).verify([check(first)]), []);
  assert.equal(
    checkFinancialLine(plain, finance(first), sources, mandate),
    undefined,
  );
});

test('different sentences citing the same website keep their own locators on a shared line', () => {
  const line = claim + '[1]（网页第1段）。西区工厂尚待验证[1]（网页第8段）。';
  const audit = citationReview(line, sources);
  assert.deepEqual(audit.verify([check(first)]), []);
  assert.ok(audit.verify([check(last)]).length);
  assert.deepEqual(
    audit.verify([{ ...check(last), claim: '西区工厂尚待验证' }]),
    [],
  );
  assert.ok(
    citationReview('报告称“' + last + '”[1]（网页第 1 段）。', sources).issues
      .length,
  );
  assert.deepEqual(
    citationReview('报告称“' + last + '”[1]（网页第 8 段）。', sources).issues,
    [],
  );
});

test('missing, malformed and provisional paragraph numbers cannot expand the allowed evidence', () => {
  for (const ids of ['0', '3', '1、3', '1—8', '八', '1,', '9007199254740992']) {
    const line = claim + '[1]（网页第' + ids + '段）。';
    assert.ok(citationReview(line, sources).issues.length, line);
    assert.ok(checkFinancialLine(line, finance(first), sources, mandate), line);
  }
  const unverified = [
    source(sources[0].content.replace(last, '[OCR 待核]\n' + last)),
  ];
  const line = claim + '[1]（网页第1、8段）。';
  assert.ok(citationReview(line, unverified).issues.length);
  assert.ok(checkFinancialLine(line, finance(first), unverified, mandate));
  assert.deepEqual(
    citedWebParagraphs('[1]（网页 第 1，8、8 段）', { end: 3 }),
    [1, 8],
  );
  assert.equal(citedWebParagraphs('[1]（PDF 第 3 页）', { end: 3 }), undefined);
  assert.equal(
    citedWebParagraphs('[1]（网页更新时间未知）', { end: 3 }),
    undefined,
  );
});

test('a page containing a continued statistical table does not lend data rows to the header paragraph', () => {
  const header = '表11 主要商品出口数量、金额及其增长速度';
  const row = '集成电路 | 亿个 | 3495 | 17.4 | 14442 | 27.4';
  const content = [
    '[网页 第 212 段]',
    header,
    '同表 [网页 第 222 段]',
    row,
  ].join('\r\n');
  const table = [source(content)];
  assert.deepEqual(webParagraphs(content), [212, 222]);
  assert.deepEqual(webParagraphParts(content), [
    { paragraph: 212, text: header },
    { paragraph: 222, text: row },
  ]);
  const statement = '报告列出集成电路出口[1]（网页第212段）。';
  const evidence = { ...check(row), claim: '集成电路出口' };
  assert.ok(citationReview(statement, table).verify([evidence]).length);
  assert.ok(checkFinancialLine(statement, finance(row), table, mandate));
  const paired = statement.replace('第212段', '第212、222段');
  assert.deepEqual(citationReview(paired, table).verify([evidence]), []);
  assert.equal(
    checkFinancialLine(paired, finance(row), table, mandate),
    undefined,
  );
  assert.ok(
    citationReview(paired, table).verify([{ ...evidence, quote: header + row }])
      .length,
  );
});
