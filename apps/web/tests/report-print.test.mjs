import assert from 'node:assert/strict';
import test from 'node:test';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';
import { chartTable } from '../src/components/MessageRenderer/EChart/table.ts';
import {
  prepareAnswerMarkdown,
  publicAnswerText,
} from '../src/lib/utils/answerMarkdown.ts';
import { scanCitations } from '../src/lib/utils/citations.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';
import {
  PrintBudget,
  PrintLimitError,
  printColumnGroups,
} from '../src/lib/utils/reportPrint.ts';

const source = {
  metadata: { url: 'https://sources.example/series.pdf', evidenceType: 'excerpt' },
  content: '[PDF 第 3 页]\nFirst 1.2\n[PDF 第 11 页]\nSecond 2.3',
};

test('complete math is isolated from citations even beyond the typesetter budget', () => {
  for (const [open, close] of [['\\[', '\\]'], ['\\(', '\\)'], ['$$', '$$'], ['$', '$']]) {
    const expression = 'x+'.repeat(8500) + 'a[1]';
    const formula = open + expression + close;
    const raw = '正文 ' + formula + ' 尾注[1]';
    assert.equal(scanCitations(raw).length, 1);
    assert.ok(reportMarkdown(raw, [source]).startsWith('正文 ' + formula));
    for (const format of ['chat', 'report', 'pdf']) {
      const { markdown } = prepareAnswerMarkdown(raw, [source], false, format);
      assert.ok(markdown.includes('tex="' + encodeURIComponent(expression) + '"'));
      assert.equal(markdown.match(/<citation /g).length, 1);
      assert.ok(markdown.includes('尾注'));
    }
  }
  const example = '\\[' + 'a+'.repeat(1900) + '\\text{<think>}\\] 末段';
  assert.equal(publicAnswerText(example), example);
  const broken = '\\[broken [1] \\[x[1]\\]';
  assert.equal(scanCitations(broken).length, 1);
  const separate = '\\[broken [1]\n~~~js\n[1]\n~~~\n<think>private</think> [1] \\]';
  assert.equal(scanCitations(separate).length, 2);
  assert.doesNotMatch(publicAnswerText(separate), /private/);
});

test('wide print bands cover all columns in order at every boundary', () => {
  for (const n of [1, 7, 8, 12, 13, 128]) {
    const groups = printColumnGroups(n);
    assert.deepEqual(groups.flat(), Array.from({ length: n }, (_, i) => i));
    assert.ok(groups.every((g) => g.length + Number(groups.length > 1) <= 7));
  }
});

test('PDF rendering budgets guard input, expansion and DOM separately', () => {
  const budget = new PrintBudget('甲'.repeat(510_000));
  budget.checkOutput('<p>' + '甲'.repeat(510_000) + '</p>');
  assert.throws(() => new PrintBudget('甲'.repeat(800_000)), PrintLimitError);
  assert.throws(() => budget.checkOutput('<td></td>'.repeat(100_001)), PrintLimitError);
  budget.reserve(90_000);
  assert.throws(() => budget.reserve(10_001), PrintLimitError);
});

test('chart data preserve point names, series, both axis units, nulls and precision', () => {
  const scatter = chartTable({
    series: [
      { name: 'One', type: 'scatter', data: [{ name: 'P', value: [1, 2] }] },
      { name: 'Two', type: 'scatter', data: [[3, 4]] },
    ],
  });
  assert.deepEqual(scatter.rows, [['One', 'P', 1, 2], ['Two', null, 3, 4]]);
  const data = chartTable({
    xAxis: { data: ['A', 'B', 'C'] },
    yAxis: { name: 'USD' },
    secondaryAxis: { name: '%' },
    series: [
      { name: 'Sales', type: 'bar', data: [1, null, 3] },
      { name: 'Margin', type: 'line', yAxisIndex: 1, data: [4, 0.123456789, 6] },
    ],
  });
  assert.deepEqual(data.columns, ['Category', 'Sales (USD)', 'Margin (%)']);
  assert.deepEqual(data.rows[1], ['B', null, 0.123456789]);
});

test('chart-only references point to every reviewed page and retain raw data', () => {
  const code = JSON.stringify({
    sourceIndices: [1],
    xAxis: { data: ['First', 'Second'] },
    series: [{ type: 'bar', data: [1.2, 2.3] }],
  });
  const points = [
    { index: 1, page: 3, quote: 'First 1.2' },
    { index: 2, page: 11, quote: 'Second 2.3' },
  ];
  const sources = [{
    ...source,
    metadata: { ...source.metadata, verifiedFigures: [{ code, points }] },
  }];
  assert.deepEqual(parseChart(code, sources).pages.get(1), [3, 11]);
  const fence = '~'.repeat(3);
  const raw = [fence + 'echart', code, fence].join('\n');
  const markdown = reportMarkdown(raw, sources);
  assert.ok(markdown.startsWith(raw + '\n\n'));
  assert.match(markdown, /series\.pdf#page=3/);
  assert.match(markdown, /series\.pdf#page=11/);
  points[1].page = 8;
  assert.ok(parseChart(code, sources).error);
  assert.doesNotMatch(reportMarkdown(raw, sources), /#page=8/);
});
