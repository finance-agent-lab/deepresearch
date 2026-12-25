import test from 'node:test';
import assert from 'node:assert/strict';
import { causalFindings } from '../src/lib/agents/search/reportCausality.ts';

const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const expectNone = (sources, lines) => {
  for (const line of lines)
    assert.deepEqual(causalFindings(line, sources), [], line);
};

test('a manufacturing inference must bind to two distinct cells of the cited product and page', () => {
  const report = [
    '[PDF 第 25 页]',
    '另见产销明细。',
    '[PDF 第 26 页]',
    '甲电子股份有限公司2025 年年度报告',
    '主要产品 单位 生产量 销售量 库存量 生产量比上年增减（%） 销售量比上年增减（%） 库存量比上年增减（%）',
    '晶圆 片 10,126,337 9,696,824 1,596,016 19.7 20.9 36.8',
    '库存量增长的原因主要是生产备货。',
  ].join('\n');
  const sources = [source(report)];
  const observation =
    '2025年晶圆销量增长20.9%，库存量增长36.8%[1]（PDF 第 26 页）。';
  const claim = '销量增长有利于摊薄单位固定成本，但备货先占用资金。';
  const line = observation + claim;
  const hints = causalFindings('## 成本\n\n' + line, sources);
  assert.equal(hints.length, 1);
  assert.equal(hints[0].line, 3);
  assert.equal(hints[0].claim, claim);
  assert.equal(hints[0].kind, 'production');
  assert.deepEqual(hints[0].sourceIndices, [1]);
  assert.match(hints[0].reason, /生产量和销售量/);
  expectNone(sources, [
    line.replace('26 页', '25 页'),
    line.replace('（PDF 第 26 页）', ''),
    line.replace('20.9', '19.7'),
    line.replace('晶圆', '模组'),
    line.replace('2025', '2023'),
    observation + '销量与毛利同向改善，与较高产出分摊固定制造成本的机制相容。',
    observation + '如果产出同步提高，销量增长有利于摊薄单位固定成本。',
    observation + '管理层认为销量增长有利于摊薄单位固定成本。',
    observation + '销量增长有利于摊薄单位固定成本的假说仍需验证。',
    observation + '“销量增长有利于摊薄单位固定成本”是一个待检验的假说。',
    observation + '销量增长未必能够摊薄固定成本。',
    observation + '\n' + claim,
    observation + '另一份资料还提到交付延误。' + claim,
  ]);
  expectNone([source(report + '\n公司确认固定制造费用下降。')], [line]);
});

test('group cash coverage alone cannot establish the return on a particular line', () => {
  const text =
    '[PDF 第 11 页]\n本集团的经营活动所得现金净额为人民币20,081百万元；购建固定资产、无形资产和其他长期资产支付的现金为人民币59,951百万元。';
  const sources = [source(text)];
  const line =
    '集团经营现金未覆盖同期购建支出，证明新增产线已经亏损[1]（PDF 第 11 页）。';
  assert.equal(causalFindings(line, sources)[0]?.kind, 'project');
  expectNone(sources, [
    line.replace('证明', '不能证明'),
    line.replace('证明', '这并不意味着'),
    line.replace('证明', '能否证明'),
    line.replace('证明', '可能说明'),
    line.replace('集团', '项目'),
    line.replace('新增产线已经亏损', '集团本期覆盖不足'),
    line.replace('集团', '若集团'),
    line.replace('证明', '公司称这证明'),
  ]);
  expectNone([source(text + '\n新增产线项目已出现亏损。')], [line]);
});

test('an objection and its counterevidence stay within the explicitly cited web paragraphs', () => {
  const text = [
    '[网页 第 3 段]',
    '公司披露芯片产品量价齐升。',
    '同表 [网页 第 5 段]',
    '公司仅披露投资额。',
    '[网页 第 6 段]',
    '报告披露同规格的价格贡献率。',
  ].join('\n');
  const refs = [source(text)];
  const line = '收入增长完全来自提价[1]（网页第3段）。';
  assert.equal(causalFindings(line, refs)[0]?.kind, 'decomposition');
  expectNone(
    refs,
    ['5', '6', '3、6', '3、9', '0'].map((n) => line.replace('3', n)),
  );
});

test('ranking revenue drivers needs more than a joint rise in volume and price', () => {
  const body =
    '报告期内，存储行业供给紧张，芯片产品量价齐升，营业收入大幅增长。';
  const refs = [source(body)];
  const line =
    '对这一设计样本，供给偏紧比单纯的产品升级更能解释收入弹性，同时实际出货又说明增长并非只有提价[1]。';
  const exclusive = '收入增长完全来自提价[1]。';
  for (const s of [line, exclusive])
    assert.equal(causalFindings(s, refs)[0]?.kind, 'decomposition');
  expectNone(refs, [
    line.replace('更能解释', '更有直接证据支持'),
    line.replace('更能解释', '或许更能解释'),
    '公司披露存储产品量价齐升，同时指出行业供给紧张[1]。',
    '涨价与收入增长相关，但不能确定提价和产品升级分别解释了多少收入增量[1]。',
    '假设收入增长完全来自提价[1]，结论如何变化？',
    '这不能证明收入增长完全来自提价[1]。',
    '作者称收入增长完全来自提价[1]。',
    '收入增长完全来自提价[1][4]。',
    '> ' + line,
    '~~~\n' + line + '\n~~~',
    '| ' + line + ' |',
  ]);
  expectNone(
    [source(body + '文中明确指出收入增长完全来自提价。')],
    [exclusive],
  );
  expectNone([source('仅披露营业收入上升。')], [line, exclusive]);
  for (const meta of [
    { evidenceType: 'snippet' },
    { unverified: true },
    { pdfPartial: true },
    { method: 'vision' },
    { method: 'ocr' },
  ])
    expectNone([source(body, meta)], [line, exclusive]);
});

test('a conclusion that reverses an explicit negative observation differs from an open question', () => {
  const sources = [
    source(
      'Sub-task throughput increased. These gains did not translate into higher story throughput.',
    ),
    source('The study didn’t analyse company-wide productivity.'),
  ];
  const result = '子任务计数增加，这说明完整交付量也增加了[1]。';
  const measured = '该研究分析了企业整体生产率[2]。';
  const findings = causalFindings(result + measured, sources);
  assert.deepEqual(
    findings.map((f) => f.kind),
    ['delivery', 'measurement'],
  );
  expectNone(sources, [
    '子任务增加并没有带来更多完整工作项[1]。',
    result.replace('说明', '不足以说明'),
    result.replace('[1]', '[2]'),
    '该研究没有分析企业整体生产率[2]。',
    '跨国研究也未分析企业整体生产率[2]。',
    '如果该研究分析了企业整体生产率，还需核查样本选择[2]。',
    '该研究是否分析了企业整体生产率[2]？',
    measured.replace('[2]', '[1]'),
  ]);
});

test('unpaired observations in separate studies cannot identify jointly successful employers', () => {
  const sources = [
    source(
      'Employees across organizations showed improvements in burnout and mental health.',
    ),
    source(
      'Companies’ revenue stayed broadly the same on average over the trial period.',
    ),
  ];
  const line =
    '跨国研究观察到员工福祉改善，另一个试点的平均营收持平，说明同一批企业实现了双赢[1][2]。';
  assert.equal(causalFindings(line, sources)[0]?.kind, 'joint');
  expectNone(sources, [
    line.replace('说明', '无法说明'),
    line.replace('说明', '不代表'),
    line.replace('[1]', ''),
    line.replace('[2]', ''),
    '两项研究均观察到积极信号，但要知道同一批企业能否同时达标，仍须匹配经营记录和员工调查[1][2]。',
  ]);
  expectNone(
    [...sources, source('逐家匹配员工调查与经营记录。')],
    [line.replace('[2]', '[2][3]')],
  );
});

test('a segment amount is not labelled revenue by a separate net profit comparison', () => {
  const amount = [
    '[网页 第 52 段]',
    '业务板块 | 2025年金额（亿元） | 2024年金额（亿元） | 同比变动',
    '同表 [网页 第 53 段]',
    '包装及材料分部 | 2175.53 | 2001.62 | 8.69%',
  ].join('\n');
  const profit = [
    '[网页 第 61 段]',
    '经营分部 | 2025年净利润（亿元） | 2024年净利润（亿元） | 同比变动',
    '同表 [网页 第 62 段]',
    '包装及材料分部 | 106.01 | 109.81 | -3.46%',
  ].join('\n');
  const report = amount + '\n' + profit;
  const line =
    '尚未与年报分部附注原表核对的二手转录显示，包装及材料分部2025年较2024年收入上升、净利润下降，其他分部则由亏转盈；但不足以量化对集团增利的贡献[1]。';
  const findings = causalFindings(line, [source(report)]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, 'segment');
  assert.match(findings[0].reason, /金额.*净利润/);
  expectNone(
    [source(report)],
    [
      line.replace('收入上升', '金额上升'),
      line.replace('收入上升', '收入下降'),
      line.replace('2025', '2026'),
      line.replace('包装', '新包装'),
      line.replace('净利润下降', '净利润增长'),
      line.replace('显示', '假设'),
      line.replace('显示', '不能证明'),
      '企业营业收入增长，分部净利润下降[1]。',
    ],
  );
  for (const other of [
    amount,
    profit,
    report.replaceAll('金额', '营业收入'),
    report.replace('2024年金额', '2023年金额'),
    report.replace('2024年净利润（亿元）', '2024年净利润（万元）'),
    report.replace('包装及材料', '单独包装'),
    report + '\n金额指各业务板块对外交易收入。',
  ])
    expectNone([source(other)], [line]);
  expectNone([source(report, { title: '各业务营收与分部净利润' })], [line]);
  expectNone(
    [source(report), source('分部收入上升。')],
    [line.replace('[1]', '[1][2]')],
  );
});

test('unrelated variation is not negation and a proposed measurement is not an outcome', () => {
  const records = [
    source('The study didn’t analyse company-wide productivity.'),
  ];
  for (const line of [
    '该研究分析了企业整体生产率，结果因行业而不同[1]。',
    '受访员工来自不同国家，研究分析了企业整体生产率[1]。',
  ])
    assert.equal(causalFindings(line, records)[0]?.kind, 'measurement', line);
  expectNone(records, [
    '该研究拟于下阶段分析企业整体生产率[1]。',
    '该研究计划分析企业整体生产率[1]。',
    '未证实该研究分析了企业整体生产率[1]。',
    '假如该研究分析了企业整体生产率，仍需核对样本[1]。',
    '不能确认该研究分析了企业整体生产率[1]。',
  ]);
});
