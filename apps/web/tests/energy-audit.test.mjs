import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { auditNumbers } =
  await import('../src/lib/agents/search/reportWriter.ts');
hooks.deregister();

const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const check = (claim, content) => auditNumbers(claim, [source(content)], '');

test('energy labels in vision rows may be quoted only as unverified transcriptions', () => {
  const rows =
    '[视觉识别 待核]\nNorth | Q1 | 12.5 | TWh\nSouth | Q1 | 5.25 | GW';
  assert.deepEqual(check('视觉识别待核，12.5 TWh 和 5.25 GW[1]。', rows), []);
  assert.deepEqual(
    check('视觉识别待核，125 亿千瓦时和525万千瓦[1]。', rows),
    [],
  );
  assert.deepEqual(check('12.5 TWh 和 5.25 GW[1]。', rows), [
    '12.5TWh',
    '5.25GW',
  ]);
  assert.deepEqual(check('识别待核，12.5 TW、12.5 GWh、5.25 GWh[1]。', rows), [
    '12.5TW',
    '12.5GWh',
    '5.25GWh',
  ]);
  assert.deepEqual(check('视觉识别待核，按12.5TWh计算[1]。', rows), [
    '12.5TWh',
  ]);
});

test('capacity, sign and percent are matched independently from batch and date fields', () => {
  const line =
    'Batch: A-317 | Date: 2025-06 | Capacity: 48.75 MWh | Change: -3.2%';
  assert.deepEqual(check('容量 48.75 MWh，变化 −3.2%[1]。', line), []);
  assert.deepEqual(check('容量 48,750 kWh，即4.875万千瓦时[1]。', line), []);
  assert.deepEqual(
    check('48.75 MW、317 MWh、2025 MWh、6 MWh、3.2%[1]。', line),
    ['48.75MW', '317MWh', '2025MWh', '6MWh', '3.2%'],
  );
  assert.deepEqual(
    check('视觉识别待核，48.75兆瓦时、-3.2%[1]。', '[视觉识别 待核]\n' + line),
    [],
  );
});

test('headers and PDF declarations retain energy dimensions without transferring their units to ratios', () => {
  const rows = [
    '[PDF 第 7 页]',
    '地区 | 发电量（万千瓦时） | 装机（GW） | 同比（%）',
    '东部 | 750 | 1.25 | 5',
    '表格 | 单位：亿千瓦时 | 售电量 | 2025年：24 | 同比增幅：15',
    '表格 | 单位：万千瓦 | 装机容量 | 2025年：230 | 利用率（%）：80',
  ].join('\n');
  assert.deepEqual(
    check('7.5GWh、125万千瓦、5%、2.4TWh、2.3GW、80%[1]（第7页）。', rows),
    [],
  );
  assert.deepEqual(
    check('750万千瓦、1.25GWh、15亿千瓦时、80万千瓦[1]。', rows),
    ['750万千瓦', '1.25GWh', '15亿千瓦时', '80万千瓦'],
  );
});

test('SI scales, full-width symbols and common Chinese electricity units compare as exact decimals', () => {
  const text = '发电量２．５亿度电，功率0.003兆瓦，回收1.6千瓦·时。';
  assert.deepEqual(check('250GWh、3000W、1600Wh[1]。', text), []);
  assert.deepEqual(check('250.001GWh、3kWh、1.6kW[1]。', text), [
    '250.001GWh',
    '3kWh',
    '1.6kW',
  ]);
  assert.deepEqual(check('1MW[1]。', '1mW'), ['1MW']);
  assert.deepEqual(check('1GWh[1]。', '1GWh/km'), ['1GWh']);
  assert.deepEqual(check('10度，2025年发布，Batch A-317。', text), []);
  assert.deepEqual(check('125亿千瓦时[1]。', 'North | Q1 | 12.5 | TWh'), []);
});

test('check adjacent citations with PDF prefix and independently cited clauses, including swapped pages', () => {
  const records =
    '[PDF 第 1 页]\n签约 72.45 MWh。\n[PDF 第 3 页]\n已交付 38.66 MWh。';
  assert.deepEqual(
    check('72.45 MWh [1]（PDF 第1页）；38.66 MWh [1](PDF p. 3)。', records),
    [],
  );
  assert.deepEqual(
    check('72.45 MWh [1]（PDF 第3页）；38.66 MWh [1](PDF p. 1)。', records),
    ['72.45MWh', '38.66MWh'],
  );
  assert.deepEqual(check('查阅原文[1]（PDF 物理第 5 页）。', records), [
    '[1] p.5',
  ]);
});

test('visual series cannot borrow another value under the same category or unit', () => {
  const rows =
    '[PDF 第 1 页]\n[视觉识别 待核]\n柱状图 | North | Q1 | 12.5 | TWh\n柱状图 | South | Q1 | 9.2 | TWh';
  assert.deepEqual(
    check('待核，Q1 为 North 12.5、South 9.2 [1]（PDF 第1页）', rows),
    [],
  );
  assert.deepEqual(
    check('待核，Q1 为 North 9.2、South 12.5 [1]（PDF 第1页）', rows),
    ['Q1 North 9.2', 'Q1 South 12.5'],
  );
  assert.deepEqual(
    check('待核，Q1 North 为 125 亿千瓦时，South 为 9.2 TWh [1]', rows),
    [],
  );
});

test('file identifiers, including inline code, must match the cited source exactly', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const docs = ['项目编号 RED-091', 'RED-091 | GRAY-0987'].map(
    (content, i) => ({
      content,
      metadata: { fileId: 'file' + i, evidenceType: 'excerpt' },
    }),
  );
  const audit = createNumberAudit(docs, '项目编号和交付码', true);
  assert.deepEqual(audit('RED-091 [1]，`GRAY-0987` [2]'), []);
  assert.deepEqual(audit('RED-091 [2]，`GRAY-0987` [1]'), ['GRAY-0987']);
  assert.deepEqual(audit('GRAY-987 [2]'), ['GRAY-987']);
  assert.deepEqual(audit('RED-091、GRAY-0987 [1,2]'), []);
});

test('when requested, citations must cover every assigned report chapter', async () => {
  const { outlineIssues } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const titles = ['全年口径', '产业口径'];
  const review = (s) => outlineIssues(s, titles, titles, '每一章给原文编号');
  const report = '## 全年口径\n全年统计[1]。\n## 产业口径\n分产业统计';
  assert.deepEqual(review(report), ['Missing section citation: 产业口径']);
  assert.deepEqual(review(report + '[2]。'), []);
});

test('a full stop inside a quote keeps its outer attribution, never an ordinary paragraph footnote', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const audit = createNumberAudit(
    [
      source('2024年样本市场全年销售额为100亿元。'),
      source('2024年仅有90亿元。'),
    ],
    '',
    true,
  );
  assert.deepEqual(
    audit(
      '附件原文为“2024年样本市场全年销售额为100亿元。”统计范围只含验收设备[1]。',
    ),
    [],
  );
  assert.deepEqual(audit('“样本市场全年销售额为100亿元。”[2]。'), ['100亿元']);
  assert.deepEqual(audit('“样本市场全年销售额为100亿元。”'), ['100亿元']);
  const hints = [];
  assert.deepEqual(
    audit('样本市场全年销售额为100亿元。范围只含设备[1]。', hints),
    ['100亿元'],
  );
  assert.match(hints[0], /本句内缺少引注.*100亿元.*候选位置 \[1\]/);
  assert.doesNotMatch(hints[0], /\[2\]/);
});

test('audit hints distinguish mismatched and missing references without changing acceptance', async () => {
  const { createNumberAudit } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const audit = createNumberAudit(
    [
      source('2024年规模以上工业发电量为94181亿千瓦时。'),
      source('2024年全社会用电量为98521亿千瓦时。'),
    ],
    '',
    true,
  );
  const hints = [];
  assert.deepEqual(
    audit(
      '发电量94181亿千瓦时[2]。用电量98521亿千瓦时。核对见原文[2]。',
      hints,
    ),
    ['94181亿千瓦时', '98521亿千瓦时'],
  );
  assert.match(hints[0], /未获同句引注支持.*候选位置 \[1\]/);
  assert.match(hints[1], /本句内缺少引注.*候选位置 \[2\]/);
  assert.deepEqual(
    audit('发电量94181亿千瓦时[1]。用电量98521亿千瓦时[2]。'),
    [],
  );
});
