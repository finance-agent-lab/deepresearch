import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/lib/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (specifier === './pdfSource' || specifier === './evidence')
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { extractHtmlSource } = await import('../src/lib/scraper.ts');
hooks.deregister();

const html =
  '<p>甲公司2025年年度报告</p><p>单位：人民币万元</p><table>' +
  '<tr><th rowspan="2">项目</th><th colspan="2">2025年</th><th colspan="2">2024年</th></tr>' +
  '<tr><th>金额</th><th>占比</th><th>金额</th><th>占比</th></tr>' +
  '<tr><td>营业收入</td><td>1,650.25</td><td>65.6%</td><td>1,600.50</td><td>70.1%</td></tr>' +
  '<tr><td>归母净利润</td><td>-12.04</td><td>-0.4%</td><td>91.04</td><td>4.1%</td></tr></table>';
const text = (body) =>
  extractHtmlSource(
    '<html><body><main>' + body + '</main></body></html>',
    'https://example.test/filing',
  ).content;
const parsed = (content, fields) =>
  financialCells(
    {
      metadata: { evidenceType: 'excerpt', ...fields },
      content,
    },
    'audit',
  );
const header = '项目 | 2025年 | 2024年 || 金额 | 占比 | 金额 | 占比';
const revenue = '营业收入 | 1,650.25 | 65.6% | 1,600.50 | 70.1%';
const profit = '归母净利润 | -12.04 | -0.4% | 91.04 | 4.1%';

test('nested HTML headers retain both original tiers and unmodified money/share rows', () => {
  const content = text('<table><tr><td>' + html + '</td></tr></table>');
  assert.deepEqual(content.split('\n'), [
    '甲公司2025年年度报告',
    '单位：人民币万元',
    header,
    revenue,
    profit,
  ]);
  const found = parsed(content);
  assert.deepEqual(
    found.map((c) => [c.year, c.metric, c.value, c.row]),
    [
      ['2025', '营业收入', '1,650.25', revenue],
      ['2024', '营业收入', '1,600.50', revenue],
      ['2025', '归母净利润', '-12.04', profit],
      ['2024', '归母净利润', '91.04', profit],
    ],
  );
  assert.ok(
    found.every(
      (c) => c.typedAnnual && c.unit === '万元' && c.issuer === '甲公司',
    ),
  );
});

test('pinned web extraction keeps the literal header, scale, anchor and only the requested row', () => {
  const content = text(html + '<p>' + '其他信息。'.repeat(150) + '</p>');
  const excerpt = selectExcerpt(content, '归母净利润', 200);
  assert.ok(excerpt.length <= 200);
  assert.ok(
    excerpt.includes(header + '\n同表 [网页 第 5 段]\n' + profit),
    excerpt,
  );
  const result = parsed(excerpt);
  assert.deepEqual(
    result.map((c) => [c.year, c.value]),
    [
      ['2025', '-12.04'],
      ['2024', '91.04'],
    ],
  );
  assert.deepEqual(parsed(excerpt.replace('同表 ', '')), []);
  assert.deepEqual(parsed(excerpt.replace('第 5 段', '第 2 段')), []);
  assert.deepEqual(
    parsed(excerpt.replace('单位：人民币万元', '单位：美元')),
    [],
  );
  assert.deepEqual(parsed(excerpt, { unverified: true }), []);
  assert.deepEqual(parsed(excerpt, { method: 'vision' }), []);
});

test('the named amount follows each year independently when columns change order', () => {
  const swapped = html
    .replace(
      '<th>占比</th><th>金额</th><th>占比</th>',
      '<th>占比</th><th>占比</th><th>金额</th>',
    )
    .replace('1,600.50</td><td>70.1%', '70.1%</td><td>1,600.50')
    .replace('91.04</td><td>4.1%', '4.1%</td><td>91.04');
  const result = parsed(text(swapped));
  assert.deepEqual(
    result.map((c) => c.value),
    ['1,650.25', '1,600.50', '-12.04', '91.04'],
  );
  const reversed = swapped
    .replace('2025年</th>', '2024年</th>')
    .replace('2024年</th></tr>', '2025年</th></tr>');
  assert.deepEqual(
    parsed(text(reversed)).map((c) => c.year),
    ['2024', '2025', '2024', '2025'],
  );
});

test('merged or unlabelled values, ambiguous years, conflicting units and extra tiers create no money cells', () => {
  for (const bad of [
    html.replace('rowspan="2"', ''),
    html.replace('rowspan="2"', 'rowspan="2x"'),
    html.replace('colspan="2"', 'colspan="3"'),
    html.replace('<td>1,650.25', '<td colspan="2">1,650.25'),
    html.replace('<td>营业收入', '<td rowspan="2">营业收入'),
    html.replace('2024年', '2025年'),
    html.replace('2024年', '2024年末'),
    html.replace('占比', '金额'),
    html.replace('金额', '调整前'),
    html.replace('金额', '金额|占比'),
    html.replace('1,650.25', '1,650.25|2024年'),
    html.replace(
      '<td>营业收入',
      '<td colspan="5">重述前</td></tr><tr><td>营业收入',
    ),
    html.replace('单位：人民币万元', ''),
    html.replace('单位：人民币万元', '单位：人民币万元</p><p>单位：元'),
    html.replace('2025年年度报告', '2025年半年度报告'),
  ])
    assert.deepEqual(parsed(text(bad)), [], bad);
  const wrong = text(html).replace('65.6%', '65.6');
  assert.ok(!parsed(wrong).some((c) => c.metric === '营业收入'));
  assert.deepEqual(parsed(text(html).replace(' || ', '\n')), []);
  const literal = html.replace(
    /<tr><th[\s\S]*?<\/tr><tr><th[\s\S]*?<\/tr>/,
    '<tr><th>' + header + '</th></tr>',
  );
  assert.ok(text(literal).includes(header));
  assert.deepEqual(parsed(text(literal)), []);
});

test('statistical monthly headers and plain tables keep their native row breaks', () => {
  const stats = html
    .replace('2025年</th>', '12月份</th>')
    .replace('2024年</th>', '同比增长</th>')
    .replaceAll('金额', '累计')
    .replaceAll('占比', '当月');
  assert.ok(
    text(stats).includes('项目 | 12月份 | 同比增长\n累计 | 当月 | 累计 | 当月'),
  );
  assert.equal(text(stats).includes(' || '), false);
});

test('multi-level rows bind the printed money columns without licensing shares or growth', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const audit = createNumberAudit(
    [{ content: text(html), metadata: { evidenceType: 'excerpt' } }],
    '研究',
    true,
  );
  const positive = '甲公司2025年营业收入为1,650.25万元[1]。';
  assert.deepEqual(audit(positive), []);
  for (const line of [
    '甲公司2025年营业收入同比增长65.6%[1]。',
    positive.replace('2025', '2024'),
    positive.replace('甲公司', '乙公司'),
    positive.replace('营业收入', '归母净利润'),
    positive.replace('万元', '千元'),
    positive.replace('1,650.25', '65.6'),
  ])
    assert.ok(audit(line).length, line);
});

test('a malformed amount/share row never supplies anonymous growth, amounts or years as prose', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  for (const content of [
    text(html),
    text(html.replace('1,650.25', '1,650.25万元')),
    text(html.replace('91.04', '91.04万元')),
  ]) {
    const audit = createNumberAudit(
      [{ content, metadata: { evidenceType: 'excerpt' } }],
      '年度报告',
      true,
    );
    for (const line of [
      '乙公司2024年归母净利润同比增长65.6%',
      '甲公司2025年营业收入同比增长65.6%',
      '甲公司2025年归母净利润同比增长4.1%',
      '乙公司2025年营业收入为1,650.25万元',
      '甲公司2024年营业收入为1,650.25万元',
      '乙公司2024年归母净利润为91.04万元',
    ])
      assert.ok(audit(line + '[1]。').length, line);
    if (content === text(html))
      assert.deepEqual(audit('甲公司2025年营业收入为1,650.25万元[1]。'), []);
  }
});
