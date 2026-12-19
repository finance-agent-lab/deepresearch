import assert from 'node:assert/strict';
import test from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const highlights = `[PDF 第 7 页]
甲电子股份有限公司2026 年半年度报告
7 / 167

[PDF 第 7 页]
单位：千元 币种：人民币
主要会计数据   本报告期   上年同期   本报告期比上年
同期增减(%)
营业收入   38,635,115   32,348,049   19.4
息税折旧及摊销前利润(“EBITDA”)   24,510,677   17,418,192   40.7`;
const panel = `[PDF 第 10 页]
甲电子股份有限公司2026 年半年度报告
10 / 167
十、非企业会计准则业绩指标说明
√适用 □不适用
单位：千元   币种：人民币
本期数   上期数
会计指标：净利润   6,438,681   3,367,678
调整项目：利息费用   1,238,035   1,200,307
调整项目：折旧及摊销   16,139,237   12,591,292
调整项目：所得税费用   694,724   258,915
非企业会计准则财务指标：息税折旧及摊销前利润   24,510,677   17,418,192`;
const filing = highlights + '\n\n' + panel;
const source = (content = filing, metadata = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    title: '甲电子股份有限公司2026 年半年度报告',
    url: 'https://example.org/report.pdf',
    ...metadata,
  },
});
const check = (record) => createNumberAudit([record], '半年度经营表现', true);
const claim =
  '甲电子股份有限公司2026年上半年折旧及摊销为16,139,237千元，上年同期为12,591,292千元 [1]（PDF 第 10 页）。';

test('an interim EBITDA reconciliation requires the same issuer and both explicit comparison totals', () => {
  const audit = check(source());
  assert.deepEqual(audit(claim), []);
  assert.deepEqual(
    audit(
      '同期，集团息税折旧及摊销前利润调节表列示的折旧及摊销为人民币16,139,237千元，上年同期为人民币12,591,292千元[1]（PDF 第 10 页）。',
    ),
    [],
  );
  assert.deepEqual(
    financialCells(source(), 'audit')
      .filter((c) => c.metric === '折旧及摊销')
      .map((c) => [c.value, c.unit, c.period]),
    [
      ['16,139,237', '千元', '2026-1-6月'],
      ['12,591,292', '千元', '2025-1-6月'],
    ],
  );
  for (const [from, to] of [
    ['甲电子', '乙电子'],
    ['2026年', '2025年'],
    ['上半年', '前三季度'],
    ['16,139,237', '12,591,292'],
    ['12,591,292', '16,139,237'],
    ['上年同期', '本期'],
    ['12,591,292', '-12,591,292'],
    ['千元', '万元'],
    ['千元', '千美元'],
    ['折旧及摊销', '净利润'],
    ['折旧及摊销', '息税折旧及摊销前利润'],
    ['折旧及摊销', '纯折旧'],
    ['折旧及摊销', '摊销'],
    ['10 页', '7 页'],
  ])
    assert.ok(audit(claim.replace(from, to)).length, from + ' -> ' + to);
});

test('an ambiguous prior period, partial row, inconsistent total or missing local scale cannot support the adjustment', () => {
  for (const content of [
    panel,
    ...[
      ['2026 年半年度报告', '2025 年半年度报告'],
      ['甲电子股份', '乙电子股份'],
      ['24,510,677', '24,510,678'],
      ['17,418,192', '17,418,193'],
      ['上年同期', '上期数'],
      ['币种：人民币', '币种：美元'],
    ].map(([a, b]) => filing.replace(a, b)),
    ...[
      ['2026 年半年度报告', '2026 年年度报告'],
      ['甲电子股份', '乙电子股份'],
      ['本期数   上期数', '上期数   本期数'],
      ['本期数   上期数', '本期数'],
      ['单位：千元', '单位：万元'],
      ['币种：人民币', ''],
      ['币种：人民币', '币种：美元'],
      ['调整项目：折旧及摊销', '调整项目：累计折旧'],
      ['6,438,681', '6,438,680'],
      ['258,915', '258,914'],
      ['12,591,292', ''],
      ['会计指标：', '[PDF 第 11 页]\n会计指标：'],
    ].map(([a, b]) => highlights + '\n\n' + panel.replace(a, b)),
  ])
    assert.equal(check(source(content))(claim).length, 2, content);
  for (const flags of [
    { method: 'ocr' },
    { method: 'vision' },
    { unverified: true },
    { evidenceType: 'snippet' },
  ])
    assert.ok(check(source(filing, flags))(claim).length);
});
