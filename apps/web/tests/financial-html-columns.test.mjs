import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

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
const header = '项目 | 2025年 | 2024年 || 金额 | 占比 | 金额 | 占比';
const revenue = '营业收入 | 1,650.25 | 65.6% | 1,600.50 | 70.1%';
const profit = '归母净利润 | -12.04 | -0.4% | 91.04 | 4.1%';

test('nested HTML headers retain both original tiers and unmodified money/share rows', () => {
  const content = text('<table><tr><td>' + html + '</td></tr></table>');
  assert.deepEqual(content.split('\n'), [
    '甲公司2025年年度报告',
    '单位：人民币万元',
    '项目 | 2025年 | 2024年',
    '金额 | 占比 | 金额 | 占比',
    revenue,
    profit,
  ]);
});
test('independent column order changes survive extraction literally', () => {
  const swapped = html
    .replace(
      '<th>占比</th><th>金额</th><th>占比</th>',
      '<th>占比</th><th>占比</th><th>金额</th>',
    )
    .replace('1,600.50</td><td>70.1%', '70.1%</td><td>1,600.50');
  assert.ok(
    text(swapped).includes(
      '金额 | 占比 | 占比 | 金额\n营业收入 | 1,650.25 | 65.6% | 70.1% | 1,600.50',
    ),
  );
});

test('ambiguous columns and conflicting units remain visible without generated metrics', () => {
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
  ]) {
    const content = text(bad);
    assert.ok(content.includes('1,650.25') && content.includes('-12.04'), bad);
    assert.ok(!content.includes(' || '), bad);
  }
  const literal = html.replace(
    /<tr><th[\s\S]*?<\/tr><tr><th[\s\S]*?<\/tr>/,
    '<tr><th>' + header + '</th></tr>',
  );
  assert.ok(text(literal).includes(header));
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
