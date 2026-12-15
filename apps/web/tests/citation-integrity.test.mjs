import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createNumberAudit,
  hasCitation,
} from '../src/lib/agents/search/reportAudit.ts';

const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const audit = (...sources) =>
  createNumberAudit(sources, '行业深度研究报告', true);

test('strict audit resolves every listed page on the original source and ignores pseudo-citations', () => {
  const verify = audit(
    source('[PDF 第 2 页]\n销售额为3亿元。\n[PDF 第 9 页]\n销售额为6亿元。'),
    source('销售额为3亿元。'),
    source('销售额为3亿元。', { evidenceType: 'snippet' }),
  );
  assert.deepEqual(verify('合计数据见[1](PDF pp. 2, 9)。'), []);
  assert.deepEqual(verify('销售额为3亿元[1]（第2、8页）。'), ['[1] p.8']);
  assert.deepEqual(verify('销售额为3亿元[1](p.9)。'), ['3亿元']);
  assert.deepEqual(verify('销售额为3亿元[1,2]（第2页）。'), ['[2] p.2']);
  assert.deepEqual(verify('销售额为3亿元[1]。'), ['[1] missing PDF page']);
  assert.deepEqual(verify('销售额为3亿元[3]。'), ['[3]', '3亿元']);
  for (const marker of [
    '`[2]`',
    '[2](https://example.org)',
    '[[2]](https://example.org)',
    '\\[2]',
    '$x[2]$',
    '\n~~~js\n[2]\n~~~',
    '［2］',
  ]) {
    assert.equal(hasCitation(marker), false, marker);
    assert.deepEqual(verify('销售额为3亿元' + marker), ['3亿元'], marker);
  }
  assert.deepEqual(verify('销售额为 $x=9亿元$ [2]'), ['9亿元']);
});

test('same amount cannot move between incompatible companies, periods, metrics and procurement stages', () => {
  const verify = audit(
    source(
      '甲公司2026年上半年营业收入3亿元。招标资格门槛为200万元。中标价为360万元。乙公司2026年前三季度营收6亿元。海风能源股份有限公司全年营收8亿元。',
    ),
  );
  for (const claim of [
    '甲公司2026年1—6月营业收入3亿元',
    '2026H1 甲公司营收30000万元',
    '乙公司2026年1-9月营收6亿元',
    '招标门槛200万元',
    '中标金额360万元',
    '海风能源股份有限公司全年营收8亿元',
  ])
    assert.deepEqual(verify(claim + '[1]。'), [], claim);
  for (const claim of [
    '乙公司2026年上半年营业收入3亿元',
    '甲公司2026年全年营业收入3亿元',
    '甲公司2026年下半年营业收入3亿元',
    '乙公司2026年第三季度营业收入6亿元',
    '陆风能源股份有限公司全年营收8亿元',
    '乙公司已回款200万元',
    '中标金额200万元',
    '营业收入200万元',
    '已签约360万元',
    '实际回款360万元',
    '已确认收入360万元',
  ])
    assert.ok(verify(claim + '[1]。').length, claim);
});

test('supported exact counts and quotations are checked on the cited page', () => {
  const verify = audit(
    source(
      '截至2026年末已投运592个虚拟电厂项目，服务电站6,029家。投运项目不等于付费客户，覆盖率仍需逐个项目核实。',
    ),
  );
  assert.deepEqual(
    verify('2026年已投运592个项目[1]。服务电站0.6029万家[1]。'),
    [],
  );
  assert.deepEqual(verify('2026年已投运999个项目。共6,020家电站[1]。'), [
    '999个',
    '6020家',
  ]);
  assert.deepEqual(
    verify('原文写道：“投运项目不等于付费客户，覆盖率仍需逐个项目核实。”[1]'),
    [],
  );
  assert.match(
    verify('原文写道：“投运项目全部属于付费客户，覆盖率已经逐个核实。”[1]')[0],
    /引文未匹配/,
  );
});

test('article counts remain separate from durations, including table units and trailing classifiers', () => {
  const verify = audit(
    source(
      '已投运虚拟电厂数量达到592个。\n| 年末 | 服务电站（家） |\n|--|--|\n| 2025 | 6029 |',
    ),
  );
  assert.deepEqual(
    verify('建议未来3个月内检查项目进度。项目用时2个季度。'),
    [],
  );
  assert.deepEqual(verify('投运592个项目[1]。服务6,029家电站[1]。'), []);
  assert.deepEqual(verify('已投运虚拟电厂999个[1]。'), ['999个']);
  assert.deepEqual(
    verify('| 年末 | 服务电站（家） | 资料 |\n|--|--|--|\n|2025|9000|[1]|'),
    ['9000家'],
  );
});

test('each tender stage, issuer and quarter is tied to its own observation', () => {
  const verify = audit(
    source(
      '投标资格要求单份合同不低于200万元，中标价360万元。合同估算价：400万元。\n甲公司营业收入2亿元，乙公司营业收入3亿元。BA公司营收4亿元。2025年海风能源股份有限公司年度报告披露营业收入8亿元。',
    ),
  );
  assert.deepEqual(
    verify('中标价360万元[1]，业绩要求200万元[1]。合同估算价400万元[1]。'),
    [],
  );
  assert.deepEqual(verify('资格门槛360万元[1]。中标价400万元[1]。'), [
    '360万元',
    '400万元',
  ]);
  assert.deepEqual(
    verify('甲公司营业收入3亿元，乙公司营业收入2亿元[1]。A公司营收4亿元[1]。'),
    ['3亿元', '2亿元', '4亿元'],
  );
  assert.deepEqual(
    verify('研究显示海风能源股份有限公司2025年全年营业收入8亿元[1]。'),
    [],
  );
  assert.deepEqual(
    verify('海风能源股份有限公司2025年上半年营业收入8亿元[1]。'),
    ['8亿元'],
  );
  const pdf = audit(
    source(
      '[PDF 第 8 页]\n单位：元\n第一季度   第二季度   第三季度   第四季度\n营业收入   10   12   20   9',
    ),
  );
  assert.deepEqual(pdf('第一季度营业收入10元[1](p.8)。'), []);
  assert.deepEqual(pdf('第三季度营业收入10元[1](p.8)。'), ['10元']);
});

test('a continued annual flow needs its printed total and an exact, complete quarterly reconciliation on that page', () => {
  const sheet = [
    '[PDF 第 5 页]',
    '测试公司 2025 年年度报告摘要',
    '经营活动产生的现金',
    '流量净额   100.30   90.00   11.44%   87.00',
    '（2） 分季度主要会计数据',
    '单位：元',
    '第一季度   第二季度   第三季度   第四季度',
    '[PDF 第 5 页]',
    '经营活动产生的现金',
    '流量净额   10.10   -0.20   40.40   50.00',
  ].join('\n');
  const claim = '2025年经营活动产生的现金流量净额为100.30元[1](PDF 第5页)。';
  const check = (s, text = claim) => audit(source(s))(text);
  assert.deepEqual(check(sheet), []);
  for (const damaged of [
    sheet.replace('100.30', '100.31'),
    sheet.replace('50.00', '49.99'),
    sheet.replace('第四季度', '第三季度'),
    sheet.replace('单位：元', '单位：万元'),
    sheet.replace('单位：元', '单位：美元'),
    sheet.replace('单位：元', ''),
    sheet.replace('年度报告', '半年度报告'),
    sheet.replace('2025', '2024'),
    sheet.replace('现金', '筹资'),
    sheet.replaceAll('经营活动产生的现金\n流量净额', '资产总计'),
    sheet.replace('50.00', '不适用'),
    sheet.replace('[PDF 第 5 页]', '[PDF 第 4 页]'),
    sheet.replace('10.10', '[OCR 待核]\n10.10'),
  ])
    assert.ok(check(damaged).length, damaged);
  for (const bad of [
    claim.replace('2025年', '2025年上半年'),
    claim.replace('2025年', '2024年'),
    claim.replace('经营活动产生的现金流量净额', '营业收入'),
    claim.replace('5页', '6页'),
  ])
    assert.ok(check(sheet, bad).length, bad);
});

test('a document-level OCR warning cannot authorize factual claims without an explicit caveat', () => {
  for (const metadata of [{ unverified: true }, { method: 'ocr' }]) {
    const check = audit(source('营业收入12万元。', metadata));
    assert.ok(check('营业收入12万元[1]。').length);
    assert.deepEqual(check('识别待核，营业收入12万元[1]。'), []);
  }
});
