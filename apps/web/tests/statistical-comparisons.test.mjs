import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const excerpt = (content, extra = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...extra },
});
const verify = (...sources) =>
  createNumberAudit(
    sources.map((s) => (typeof s === 'string' ? excerpt(s) : s)),
    '比较完整年度数据',
    true,
  );
const prior =
  '[网页 第 1 段]\n2024年，同城快递业务量累计完成156.4亿件，同比增长14.6%；异地快递业务量累计完成1555.7亿件，同比增长22.1%；国际/港澳台快递业务量累计完成38.7亿件，同比增长26.3%。';
const current =
  '[网页 第 42 段]\n从业务类型看，2025年，同城快递业务量累计完成157.9亿件，同比增长1.0%；异地快递业务量累计完成1789.4亿件，同比增长15.0%；国际/港澳台快递业务量累计完成42.2亿件，同比增长8.8%。';

test('a trailing YoY year does not redate the initial volume of a fully evidenced category comparison', () => {
  const audit = verify(prior, current);
  const first =
    '按全年件量口径，同城快递由2024年的156.4亿件增至2025年的157.9亿件，2025年同比增长1.0%[1][2]。';
  const second =
    '异地快递由1555.7亿件增至1789.4亿件，2025年同比增长15.0%[1][2]。';
  const third =
    '国际/港澳台快递由38.7亿件增至42.2亿件，2025年同比增长8.8%[1][2]。';
  assert.deepEqual(audit(first + second + third), []);
  for (const bad of [
    first.replace('2024年', '2023年'),
    first.replace('2025年的', '2024年的'),
    second.replace('异地', '同城'),
    second.replace('1555.7', '38.7'),
    second.replace('1789.4', '42.2'),
    second.replace('15.0', '8.8'),
    second.replace('2025年', '2024年'),
    second.replace('增至', '降至'),
    second.replace('增长', '下降'),
    second.replaceAll('亿件', '万件'),
    second.replace('[1]', ''),
    second.replace('[2]', ''),
    third.replace('国际/港澳台快递', '国际快递'),
  ])
    assert.ok(audit(bad).length, bad);
  for (const damaged of [
    prior.replace('2024年', '2024年1—11月'),
    prior.replace('异地快递业务量', '异地快递销量'),
    prior.replace('同比增长22.1%', '增长22.1%'),
    prior.replace('2024年', '2023年'),
  ])
    assert.ok(verify(damaged, current)(second).length, damaged);
});

test('the same date constraint works for declining sales outside delivery services', () => {
  const year =
    '[网页 第 7 段]\n2023年高端机床销量达到800台，同比增长2.5%；普通机床销量达到300台，同比增长5.5%。';
  const next =
    '[网页 第 8 段]\n2024年高端机床销量达到720台，同比下降10.0%；普通机床销量达到240台，同比下降20.0%。';
  const check = verify(year, next);
  const line = '普通机床销量从300台降至240台，2024年同比下降20.0%[1][2]。';
  assert.deepEqual(check(line), []);
  assert.ok(check(line.replace('普通', '高端')).length);
  assert.ok(check(line.replace('20.0', '10.0')).length);
});

const header = '指标名称 | 单位 | 12月份 | 比去年同期增长（%）';
const subheader = '累计 | 当月 | 累计 | 当月';
const row = '1、快递业务 | 亿元 | 14033.5 | 1378.9 | 13.8 | 13.6';
const table = [
  '[网页 第 39 段]',
  '全国邮政行业发展情况表',
  header,
  subheader,
  '同表 [网页 第 54 段]',
  row,
  '[网页 第 1 段]',
  '12月份，邮政行业业务收入完成1620.4亿元，同比增长11.9%。其中，快递业务收入完成1378.9亿元，同比增长13.6%。',
  '2024年，邮政行业业务收入（不包括储蓄银行收入）累计完成1.7万亿元，同比增长10.7%。其中，快递业务收入累计完成1.4万亿元，同比增长13.8%。',
].join('\n');
const revenue = '2024年全国快递业务收入为14033.5亿元[1]。';

test('Chinese paragraph locators survive normalization, bind the actual passage, and do not turn Markdown links into evidence', () => {
  const audit = verify(
    '[网页 第 1 段]\n进口方面，2026年11月办公设备进口金额150万元，同比增长10%。\n\n' +
      '[网页 第 8 段]\n11月电子元件进口金额360万元，同比增长30%。其中11月集成电路进口486亿个，同比增长3.6%，进口金额221万元，同比增长62.1%；1-11月累计进口金额828万元，同比增长58.4%。',
  );
  const statement =
    '2026年1—11月集成电路累计进口金额为828万元，同比增长58.4%[1]（网页第8段）。';
  assert.deepEqual(audit(statement), []);
  assert.ok(
    verify(table)(revenue.replace('[1]', '[1]（网页第39、55段）')).length,
  );
  assert.deepEqual(
    verify(table)(revenue.replace('[1]', '[1]（网页第39、54段）')),
    [],
  );
  for (const changed of [
    statement.replace('第8段', '第1段'),
    statement.replace('第8段', '第9段'),
    statement.replace('2026', '2025'),
    statement.replace('1—11月', '11月'),
    statement.replace('（网页第8段）', '(网页第8段)'),
    statement.replace('（网页第8段）', '(https://example.org)'),
  ])
    assert.ok(audit(changed).length, changed);
});

test('a paired volume and annual amount can repeat the same component without changing its period', () => {
  const audit = verify(
    table +
      '\n[网页 第 6 段]\n2024年，全国快递业务量累计完成1750.8亿件，同比增长21.5%。',
  );
  const paired =
    '2024年，全国快递业务量为1750.8亿件，快递业务收入累计为14033.5亿元[1]。';
  assert.deepEqual(audit(paired), []);
  for (const invalid of [
    paired.replace('快递业务收入', '邮政业务收入'),
    paired.replace('快递业务量', '邮政业务量'),
    paired.replace('，快递业务收入', '，12月快递业务收入'),
    paired.replace('累计为', '当月为'),
    paired.replace('2024年', '2025年'),
    paired.replace('，快递业务收入', '，2025年快递业务收入'),
  ])
    assert.ok(audit(invalid).includes('14033.5亿元'), invalid);
});

test('a complete paired December grid needs a matching dated disclosure and distinct monthly comparator', () => {
  const audit = verify(table);
  assert.deepEqual(audit(revenue), []);
  assert.deepEqual(audit('2024年快递业务收入全年累计值为14033.5亿元[1]。'), []);
  const reversed = table
    .replace(subheader, '当月 | 累计 | 当月 | 累计')
    .replace(row, '1、快递业务 | 亿元 | 1378.9 | 14033.5 | 13.6 | 13.8');
  assert.deepEqual(verify(reversed)(revenue), []);
  for (const bad of [
    revenue.replace('全国', '12月'),
    revenue.replace('全国', '1—11月'),
    revenue.replace('2024', '2025'),
    revenue.replace('收入', '量'),
    revenue.replace('收入', '当月收入'),
    revenue.replace('快递', '其他'),
    revenue.replace('亿元', '万元'),
    revenue.replace('[1]', ''),
  ])
    assert.ok(audit(bad).length, bad);
  for (const damaged of [
    table.replace(subheader + '\n', ''),
    table.replace(subheader, '累计 | 当月 | 当月 | 累计'),
    table.replace(header, '指标名称 | 单位 | 11月份 | 比去年同期增长（%）'),
    table.replace('14033.5 | 1378.9', '1378.9 | 14033.5'),
    table.replace('13.8 | 13.6', '13.6 | 13.8'),
    table.replace('累计完成1.4', '累计完成1.5'),
    table.replace('1378.9亿元', '1379.0亿元'),
    table.replace('2024年', '2023年'),
    table.replace('1、快递业务', '1、其他业务'),
    table.replace('| 亿元 |', '| 万元 |'),
    table.replace(subheader, '[网页 第 41 段]\n' + subheader),
    table.replace('同表 [网页', '[网页'),
    table.split('[网页 第 1 段]')[0],
    table.replace(subheader + '\n', '') +
      '\n[网页 第 37 段]\n全国邮政行业发展情况表\n' +
      header +
      '\n' +
      subheader,
  ])
    assert.ok(verify(damaged)(revenue).length, damaged);
  assert.ok(verify(excerpt(table, { unverified: true }))(revenue).length);
});

const statement = [
  '[网页 第 10 段]',
  '甲公司2025 年年度报告摘要',
  '单位：万元 币种：人民币',
  '主要指标 2025 年 2024 年 本期比上年同期增减（%）',
  '资产负债率（%） 34.86 33.31 1.55',
  '[网页 第 14 段]',
  '扣除非经常性损益后净利润 421,856.44 384,436.05 9.73',
  'EBITDA 全部债务比 1.16 1.27 -8.66',
  '利息保障倍数 45.21 48.47 -6.73',
  '甲公司2025 年年度报告摘要',
].join('\n');
const quoted =
  '摘要另列“扣除非经常性损益后净利润”同比增长9.73%，该行未注明归母口径[1]。';

test('a continued annual percent column needs contiguous physical rows, two matching titles and exact arithmetic', () => {
  const audit = verify(statement);
  assert.deepEqual(audit(quoted), []);
  assert.deepEqual(
    audit(quoted.replace('摘要另列', '甲公司2025年摘要另列')),
    [],
  );
  for (const bad of [
    quoted.replace('摘要另列', '乙公司2025年摘要另列'),
    quoted.replace('摘要另列', '甲公司2024年摘要另列'),
    quoted.replace('摘要另列', '甲公司上半年摘要另列'),
    quoted.replace('后净利润', '后归母净利润'),
    quoted.replace('净利润', '营业收入'),
    quoted.replace('同比增长', '同比下降'),
    quoted.replace('[1]', ''),
  ])
    assert.ok(audit(bad).length, bad);
  for (const bad of [
    statement.replace('第 14', '第 15'),
    statement.replace('第 14', '第 13'),
    statement.replace('主要指标', '其他'),
    statement.replace('（%）', '（万元）'),
    statement.replace('1.55', '1.56'),
    statement.replace('421,856', '423,856'),
    statement.replace('2024 年', '2023 年'),
    statement.replace('甲公司', '乙公司'),
    statement.replace('34.86', '34.85'),
    statement.replace('单位：万元', '单位：美元'),
    statement.replace('第 14 段]', '第 14 段]\n[OCR 待核]'),
  ])
    assert.ok(verify(bad)(quoted).length, bad);
});

test('a verified continued row also binds both level columns to the exact issuer, label, year and unit', () => {
  const input = statement.replaceAll('甲公司', '样例物流股份有限公司');
  const audit = verify(input);
  const current =
    '样例物流2025年“扣除非经常性损益后净利润”为421,856.44万元[1]。';
  const prior = '样例物流2024年“扣除非经常性损益后净利润”为384,436.05万元[1]。';
  const rate = '样例物流2025年“扣除非经常性损益后净利润”同比增长9.73%[1]。';
  assert.deepEqual(audit(prior + current + rate), []);
  assert.deepEqual(
    audit('据年报摘要主要指标表，' + current.replace('为421', '为人民币421')),
    [],
  );
  assert.ok(audit('据其他物流年报摘要主要指标表，' + current).length);
  assert.deepEqual(
    audit(current.replace('样例物流', '样例物流股份有限公司')),
    [],
  );
  for (const sentence of [current, prior, rate]) {
    assert.ok(audit(sentence.replace('样例物流', '其他物流')).length);
    assert.ok(audit(sentence.replace('后净利润', '后归母净利润')).length);
    assert.ok(audit(sentence.replace('年“', '年上半年“')).length);
    assert.ok(verify(input.replace('第 14', '第 15'))(sentence).length);
    assert.ok(verify(input.replace('1.55', '1.54'))(sentence).length);
  }
  for (const invalid of [
    current.replace('2025', '2024'),
    current.replace('2025年', ''),
    current.replace('万元', '千元'),
    prior.replace('2024', '2025'),
    prior.replace('384,436.05', '421,856.44'),
    prior.replace('“扣除非经常性损益后净利润”', '该指标'),
  ])
    assert.ok(audit(invalid).length, invalid);
});

test('a second copy of the same revenue no longer lends a monthly total to a different period', () => {
  const audit = verify(
    table + '\n[网页 第 80 段]\n快递业务收入（亿元） | 地区\n14033.5 | 全国',
  );
  assert.deepEqual(audit('2024年12月快递业务收入为1378.9亿元[1]。'), []);
  assert.deepEqual(audit(revenue), []);
  assert.ok(audit('2024年快递业务收入为1378.9亿元[1]。').length);
  assert.ok(audit('2025年快递业务收入为14033.5亿元[1]。').length);
  assert.ok(audit('2024年12月快递业务收入为14033.5亿元[1]。').length);
});

test('bare grouped financial operands inherit a clear local denomination and still need intact cells', () => {
  const filing = excerpt(
    '[PDF 第 8 页]\n甲公司2025年年度报告\n单位：千元 币种：人民币\n项目   2025年   2024年\n营业收入   1,200   1,100\n净利润   150   140',
  );
  const check = verify(filing);
  const line =
    '甲公司年报以**人民币千元**列示营业收入由2024年的1,100增至2025年的1,200 [1]（PDF 第 8 页）。';
  assert.deepEqual(check(line), []);
  assert.deepEqual(
    check(
      line.replace('以**人民币千元**列示', '').replace('1,200', '1,200千元'),
    ),
    [],
  );
  assert.deepEqual(
    check('甲公司2025年营业收入为1,200千元 [1]（PDF 第 8 页）。'),
    [],
  );
  for (const bad of [
    line.replace('1,100', '1,200'),
    line.replace('千元', '万元'),
    line.replace('营业收入', '净利润'),
    line.replace('第 8 页', '第 2 页'),
    line.replace('以**人民币千元**列示', ''),
    line.replace('列示', '列示。\n'),
  ])
    assert.ok(check(bad).length, bad);
  const flat = verify(
    '[网页 第 1 段]\n单位：人民币千元2025年2024年本年比上年增减2023年营业收入1,2001,1009.09%999',
  );
  assert.deepEqual(flat(line.replace('（PDF 第 8 页）', '')), [
    '1100千元',
    '1200千元',
  ]);
});

test('document year and owner can precede a different observation year, without changing the comparison base', () => {
  const audit = verify(statement.replaceAll('甲公司', '样例物流股份有限公司'));
  const filing = '样例物流2025年年度报告摘要主要指标表列示，';
  const prior =
    filing + '2024年“扣除非经常性损益后净利润”为384,436.05万元人民币[1]。';
  const change =
    '按' + filing + '2025年“扣除非经常性损益后净利润”较2024年增长9.73%[1]。';
  assert.deepEqual(audit(prior + change), []);
  for (const line of [
    prior.replace('2025', '2024'),
    prior.replace('样例物流', '另一物流'),
    prior.replace('2024年', '2025年'),
    change.replace('较2024', '较2023'),
    change.replace('后净利润', '后归母净利润'),
    change.replace('增长', '下降'),
  ])
    assert.ok(audit(line).length, line);
});
