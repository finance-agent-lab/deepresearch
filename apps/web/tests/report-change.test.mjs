import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeNote } from '../src/lib/agents/search/reportChange.ts';
import { selectReportFigures } from '../src/lib/agents/search/reportFigures.ts';

function verified(
  text,
  metric,
  unit,
  series,
  title = metric,
  passageIndex = 1,
) {
  const points = series.map(([label, value]) => ({
    label,
    value,
    sourceIndex: 1,
    passageIndex,
  }));
  const type = points.length > 2 ? 'line' : 'bar';
  const result = selectReportFigures(
    { figures: [{ title, metric, unit, type, groupIndex: 1, points }] },
    [{ content: text, metadata: { evidenceType: 'excerpt' } }],
    1,
  );
  assert.deepEqual(result.rejected, []);
  return result.accepted[0];
}

function annual(start, end) {
  return verified(
    [
      '[PDF 第 7 页]',
      '甲公司2024年年度报告',
      '单位：万元',
      '2024年   2023年   2022年',
      '[PDF 第 7 页]',
      '营业收入   ' + end + '   5.7   ' + start,
    ].join('\n'),
    '营业收入',
    '万元',
    [
      ['2022年', start],
      ['2023年', 5.7],
      ['2024年', end],
    ],
    '甲公司2022—2024年营业收入',
    2,
  );
}

test('an accepted split table uses chronological endpoints and decimal arithmetic, not adjacent years or CAGR', () => {
  const figure = annual(0.1, 0.3);
  const before = structuredClone(figure);
  assert.equal(
    changeNote(figure, '中国行业研究'),
    '按原表计算，营业收入（2022年 → 2024年）的变化为 0.3 万元 − 0.1 万元 = 0.2 万元，相对变动为 0.2 ÷ 0.1 × 100% = 200% [1]（PDF 第 7 页）。',
  );
  assert.deepEqual(figure, before);
  const decrease = changeNote(annual(9000, 6000), '用英文撰写行业分析');
  assert.match(decrease, /6,000 万元 − 9,000 万元 = -3,000 万元/);
  assert.match(
    decrease,
    /relative change is -3,000 ÷ 9,000 × 100% ≈ -33.33% \[1\] \(PDF p. 7\)/,
  );
});

test('a rate changes by percentage points, without a second growth rate', () => {
  const figure = verified(
    [
      '[PDF 第 3 页]',
      '甲公司2024年半年度报告',
      '主要财务指标   本报告期   上年同期   本报告期比上年',
      '同期增减(%)',
      '毛利率(%)   23.1   25.4   减少2.3个百分点',
    ].join('\n'),
    '毛利率',
    '%',
    [
      ['上年同期', 25.4],
      ['本报告期', 23.1],
    ],
    '甲公司2024年上半年毛利率',
  );
  assert.equal(
    changeNote(figure, '对照报告'),
    '按原表计算，毛利率（上年同期 → 本报告期）的变化为 23.1% − 25.4% = -2.3 个百分点 [1]（PDF 第 3 页）。',
  );
  assert.match(
    changeNote(figure, 'Analyze the margin'),
    /-2.3 percentage points/,
  );
});

test('percent change requires a positive base and non-negative end, and tiny changes retain a sign', () => {
  for (const [start, end] of [
    [-2, 1],
    [0, 1],
    [3, -5],
  ]) {
    const note = changeNote(annual(start, end), '收入变化');
    assert.ok(note.includes('= ' + (end - start) + ' 万元'));
    assert.doesNotMatch(note, /%|相对变动/);
  }
  assert.match(changeNote(annual(3, 0), '收入变化'), /= -100%/);
  assert.match(
    changeNote(annual(600000, 599999.9), '收入变化'),
    /≈ -0\.0000167%/,
  );
});

test('the source must supply one intact verified row, not related prose', () => {
  const narrative = verified(
    '[网页 第 1 段]\n2022年营业收入为10万元。2023年营业收入为12万元。',
    '营业收入',
    '万元',
    [
      ['2022年', 10],
      ['2023年', 12],
    ],
  );
  assert.equal(changeNote(narrative, '收入分析'), undefined);
  for (const alter of [
    (f) => {
      f.points[1].sourceIndex = 2;
    },
    (f) => {
      f.points[1].passageIndex++;
    },
    (f) => {
      f.points[1].page++;
    },
    (f) => {
      f.points[0].value = 9;
    },
    (f) => {
      f.data.basis = 'estimate';
    },
    (f) => {
      f.data.yAxis.name = '元';
    },
    (f) => {
      f.title += '预测情景';
    },
    (f) => {
      f.points.forEach((p) => (p.quote += '\n[视觉识别 待核]'));
    },
    (f) => {
      f.points.forEach(
        (p) => (p.quote = '营业收入   20   5.7\n营业利润   10   12'),
      );
    },
  ]) {
    const f = annual(10, 20);
    alter(f);
    assert.equal(changeNote(f, '研究报告'), undefined);
  }
});

test('categories, mixed durations, overlapping windows and reversed time are not endpoint comparisons', () => {
  for (const labels of [
    ['东部', '西部', '中部'],
    ['2024年', '2023年', '2022年'],
    ['2022年', '2023年末', '2024年'],
    ['2023年1—3月', '2023年2—4月', '2023年3—5月'],
    ['2023年1—3月', '2023年1—6月', '2023年1—9月'],
    ['2023年1月', '2023年13月', '2024年3月'],
    ['2023年第一季度', '第二季度', '第三季度'],
  ]) {
    const f = annual(10, 20);
    f.points.forEach((p, i) => (p.label = labels[i]));
    f.data.xAxis.data = labels;
    assert.equal(changeNote(f, '研究报告'), undefined);
  }
});

test('explicit language, brevity, formula and no-derivation requirements take priority', () => {
  const f = annual(3, 4);
  for (const prompt of [
    '只用原始数据',
    '不要自行计算差额',
    '请勿给出计算公式',
    '限定 900 字',
    '两百字以内',
    'Strict word limit',
    'Under 200 words',
    'Do not calculate growth',
    'No extra calculations',
    'Reported values only',
  ])
    assert.equal(changeNote(f, prompt), undefined, prompt);
});
