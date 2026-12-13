import test from 'node:test';
import assert from 'node:assert/strict';
import { compiler, RuleType } from 'markdown-to-jsx';
import { chartCatalog } from '../src/lib/charts/catalog.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';
import { prepareAnswerMarkdown } from '../src/lib/utils/answerMarkdown.ts';
import { priceHistorySource } from '../src/lib/agents/search/widgets/priceHistory.ts';

const sources = [
  {
    content: 'Revenue: 1,200.50 and 830. Loss: −14.2%',
    metadata: { url: 'https://example.org/data' },
  },
];
const line = {
  sourceIndices: [1],
  xAxis: { data: ['Q1', 'Q2'] },
  series: [{ type: 'line', data: [1200.5, 830] }],
};
const parse = (input) => parseChart(JSON.stringify(input), sources);

function blocks(text) {
  const code = [];
  compiler(text, {
    renderRule(next, node) {
      if (node.type === RuleType.codeBlock)
        code.push([node.lang, node.text.trim()]);
      return next();
    },
  });
  return code;
}

test('all finance examples survive the real Markdown parser', () => {
  for (const { id, example } of chartCatalog) {
    const raw = '```echart\n' + JSON.stringify(example, null, 2) + '\n```';
    const { markdown, speech } = prepareAnswerMarkdown(raw, [], false);
    const [[lang, code]] = blocks(markdown);
    assert.equal(lang, 'echart');
    assert.ok(parseChart(code, []).data, id);
    assert.equal(speech, '');
  }
});

test('citations only affect prose, not arrays or ordinary code', () => {
  const ordinary = '```js\nconst list = [1, 2];\n```';
  const json = JSON.stringify(line);
  const raw =
    'Result[1] and `[1]`\n\n```ECHARTS\n' +
    json +
    '\n```\n\n' +
    ordinary +
    '\n\n```\nechart\n' +
    json +
    '\n```\n\nEnd[1]';
  const { markdown, speech } = prepareAnswerMarkdown(raw, sources, false);
  assert.equal(markdown.match(/<citation /g).length, 2);
  assert.deepEqual(blocks(markdown), [
    ['echart', json],
    ['js', 'const list = [1, 2];'],
    ['echart', json],
  ]);
  assert.match(markdown, /`\[1\]`/);
  assert.doesNotMatch(speech, /1200/);
});

test('no raw data is shown while a chart streams, even with a partial closing fence', () => {
  const raw = '```echart\n' + JSON.stringify(line) + '\n```';
  for (let length = 9; length < raw.length; length++) {
    const { markdown } = prepareAnswerMarkdown(
      raw.slice(0, length),
      sources,
      true,
    );
    assert.deepEqual(blocks(markdown), [['echart-pending', '...']]);
  }
  assert.equal(
    blocks(prepareAnswerMarkdown(raw, sources, true).markdown)[0][0],
    'echart',
  );
});

test('validates source ids, numeric tokens, rows, gaps and JSON', () => {
  assert.ok(parse(line).data);
  assert.ok(parse({ ...line, sourceIndices: [2] }).error);
  assert.ok(
    parse({ ...line, series: [{ type: 'line', data: [1200.5, 83] }] }).error,
  );
  assert.ok(
    parse({ ...line, series: [{ type: 'line', data: [-14.2, 830] }] }).data,
  );
  assert.ok(parse({ ...line, xAxis: { data: ['a', 'b', 'c'] } }).error);
  assert.ok(parseChart('{bad', []).error);
  assert.ok(parseChart(' '.repeat(64001), []).error);
  const unsafe = parse({
    ...line,
    tooltip: { formatter: 'alert(1)' },
    graphic: { type: 'image' },
    title: { text: 'OK', link: 'javascript:bad' },
  });
  assert.equal(unsafe.data.tooltip, undefined);
  assert.equal(unsafe.data.graphic, undefined);
  assert.deepEqual(unsafe.data.title, { text: 'OK' });
});

test('rejects impossible candles, negative volume and mismatched axes', () => {
  const candles = structuredClone(chartCatalog[0].example);
  candles.series[0].data[0][2] = 500;
  assert.ok(parse(candles).error);
  const invalidVolume = structuredClone(chartCatalog[0].example);
  invalidVolume.series[1].data[0] = -1;
  assert.ok(parse(invalidVolume).error);
  const combo = structuredClone(chartCatalog[1].example);
  combo.yAxis.pop();
  assert.ok(parse(combo).error);
});

test('daily stock results preserve exchange dates and ECharts candle order', () => {
  const quotes = [1, 2].map((day) => ({
    date: new Date(Date.UTC(2026, 0, day, 17)),
    open: 41,
    high: 47,
    low: 39,
    close: 46,
    volume: 17,
  }));
  const source = priceHistorySource('TEST', 'CNY', 'Asia/Shanghai', quotes);
  assert.match(source.content, /2026-01-02 \| 41 \| 46 \| 39 \| 47 \| 17/);
  const chart = {
    sourceIndices: [1],
    xAxis: { data: ['2026-01-02', '2026-01-03'] },
    series: [
      {
        type: 'candlestick',
        data: [
          [41, 46, 39, 47],
          [41, 46, 39, 47],
        ],
      },
    ],
  };
  assert.ok(parseChart(JSON.stringify(chart), [source]).data);
  chart.series[0].data[0] = [46, 41, 39, 47];
  assert.ok(parseChart(JSON.stringify(chart), [source]).error);
});
