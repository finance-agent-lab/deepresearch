import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditProse,
  argumentMemory,
  chapterLines,
  digestIssue,
  narrativeScope,
  repeatedProseIssues,
  reusedComparisons,
} from '../src/lib/agents/search/reportProse.ts';
import { outlineIssues } from '../src/lib/agents/search/reportAudit.ts';

const sections = ['出货', '现金'].map((section) => ({
  section,
  gap: '',
  supporting: [],
  counter: [],
}));
const report = [
  '## 出货',
  '销量增加不能证明终端需求回升。出货增加而零售持平[1][2]。',
  '经销商补库存也会推高当期出货。若终端销量同步攀升，才支持需求回暖。',
  '## 现金',
  '收现增长仍有时点因素。收现增加而应收减少[3]。',
  '旧账回收也能带来当期现金流入。若新增订单放缓，收现增长难以持续。',
  '渠道补库可能高估真实需求，收回旧账也会掩盖新增订单不足。两者叠加时，扩产应等待终端与订单同时回暖。',
].join('\n');
const checks = [
  {
    line: 2,
    interpretationLine: 3,
    counterChecks: [],
    treatment: 'analysis',
    argument: {
      judgment: '销量增加不能证明终端需求回升',
      reason: '经销商补库存也会推高当期出货',
      challenge: '若终端销量同步攀升',
    },
  },
  {
    line: 5,
    interpretationLine: 5,
    counterChecks: [],
    treatment: 'analysis',
    argument: {
      judgment: '收现增长仍有时点因素',
      reason: '旧账回收也能带来当期现金流入',
      challenge: '若新增订单放缓',
    },
  },
];
const links = {
  opening: '销量增加不能证明终端需求回升',
  conclusion: '扩产应等待终端与订单同时回暖',
  connections: [
    { fromLine: 2, phrase: '渠道补库可能高估真实需求' },
    { fromLine: 5, phrase: '收回旧账也会掩盖新增订单不足' },
  ],
};
function audit(text = report, entries = checks, bridge = links) {
  return auditProse(text, sections, false, entries, bridge);
}

test('a conditional conclusion uses evidence from two chapters including uncited reasoning', () => {
  const result = audit();
  assert.equal(result.status, 'verified', result.issues.join(' '));
  assert.equal(result.analyzed, 2);
  assert.equal(result.linkedChapters, 2);
  assert.equal(result.results[0].reasonLine, 3);
  assert.match(
    argumentMemory(report, sections)[0].consequence,
    /若终端销量同步攀升/,
  );
});

test('a repeated numerical contrast prompts a reading check without blocking a new inference', () => {
  const comparison = report
    .replace('销量增加不能', '产出增加 +22.2% [9]。销量增加不能')
    .replace('经销商补', '手机产量却下降13.5% [9]。经销商补')
    .replace(
      '收现增长仍',
      '手机减产13.5% [9]，芯片则增长了22.2% [9]。收现增长仍',
    );
  const review = audit(comparison);
  assert.equal(review.status, 'verified', review.issues.join(' '));
  assert.match(
    review.warnings.join(' '),
    /第 2、3 行和第 5 行复用了来源 \[9\]/,
  );
  for (const changed of [
    comparison.replace('22.2%', '22.3%'),
    comparison.replace('13.5%', '13.5个百分点'),
    comparison.replace('[9]', '[10]'),
    comparison.replace('[9]，', '[10]，'),
    comparison.replace('产出增加 +22.2% [9]。', '`产出增加 +22.2% [9]。`'),
  ])
    assert.ok(!audit(changed).warnings.some((w) => w.includes('复用')));
});

test('a single source and similar qualification across chapters are a reading prompt, not a blocker', () => {
  const first =
    '新华网摘录所列的前11个月累计和11月单月，快递业务收入同比增速均高于件量同比增速[11]。摘录未标明统计年份，链接路径中的日期也不能确认统计年份或正式月报发布日期。';
  const later =
    '新华网摘录所列前11个月累计和11月单月，快递业务收入同比增速均高于件量同比增速，但摘录未标明统计年份，链接路径日期不能确定统计年份或正式月报发布日期[11]。';
  const text = report
    .replace('出货增加', first + '出货增加')
    .replace('收现增加', later + '收现增加');
  const result = audit(text);
  assert.equal(result.status, 'verified', result.issues.join(' '));
  assert.match(
    result.warnings.join(' '),
    /第 2 行和第 5 行对来源 \[11\].*相近/,
  );
  for (const changed of [
    later.replace('[11]', '[10]'),
    later.replace('[11]', '[11]（PDF 第 8 页）'),
    later.replace('前11个月', '前10个月'),
    later.replace('高于', '低于'),
    later.replace('[11]', '，与上年同期相比结论相反[11]'),
    later +
      '和年度趋势对照后可见，观察窗口改变会逆转比较结果，仍需在对齐观察时间后检验该差异。',
    '\n~~~\n' + later + '\n~~~\n',
  ])
    assert.ok(
      !audit(text.replace(later, changed)).warnings.some((w) =>
        w.includes('同一要点'),
      ),
      changed,
    );
  const one = ['## 出货', first, later].join('\n');
  assert.deepEqual(reusedComparisons(one, chapterLines(one, sections)), []);
});

test('paragraph length counts visible prose without PDF locators, citations, code or protected lines', () => {
  const body = '交付'.repeat(249) + '期。';
  const exact = body + ' [7]（PDF 第 123 页） `' + '伪'.repeat(99) + '`';
  const long = '新' + exact;
  const text = report + '\n' + long;
  const result = audit(text);
  assert.equal(result.status, 'verified', result.issues.join(' '));
  assert.match(result.warnings.join(' '), /第 8 行单段过长（501 个可读字符/);
  const safe = [
    '## 出货',
    exact,
    '| ' + long + ' |',
    '~~~',
    long,
    '~~~',
    '受保护' + long,
  ].join('\n');
  assert.deepEqual(
    reusedComparisons(safe, chapterLines(safe, sections, ['受保护' + long])),
    [],
  );
});

test('neither self-reference, repeated evidence nor an appendix can substitute for cross-chapter synthesis', () => {
  const text = report + '[4]\n## 附录\n另一组客户样本没有这一现象[5]。';
  const scope = narrativeScope(
    chapterLines(text, [...sections, { section: '附录', role: 'supplement' }]),
    false,
  );
  assert.deepEqual(scope.premiseLines, [[2], [5]]);
  for (const fromLine of [2, 7, 9]) {
    const b = structuredClone(links);
    b.connections[1].fromLine = fromLine;
    assert.equal(audit(text, checks, b).status, 'failed');
  }
  assert.equal(audit(report, checks, null).status, 'failed');
  assert.equal(
    audit(report, checks, { ...links, conclusion: links.opening }).status,
    'failed',
  );
  const repeated = report + '\n' + report.split('\n')[1];
  assert.match(audit(repeated).issues.join(' '), /逐字复用/);
});

test('citations and editorial explanations cannot replace actual reasoning in this chapter', () => {
  for (const change of [
    { reason: checks[1].argument.reason },
    { reason: checks[0].argument.judgment },
    { reason: '审稿人在备注中补充了机制' },
    { challenge: '' },
  ]) {
    const entries = structuredClone(checks);
    Object.assign(entries[0].argument, change);
    assert.equal(audit(report, entries).status, 'failed');
  }
  const entries = structuredClone(checks);
  entries[0].interpretationLine = 1;
  assert.equal(audit(report, entries).status, 'failed');
});

test('tables, captions, code, quotes and program-generated lines do not count as prose', () => {
  const reason = checks[0].argument.reason;
  for (const formatted of [
    '| ' + reason + ' |',
    '图 1：' + reason,
    '~~~\n' + reason + '\n~~~',
    '> ' + reason,
    '![示例](' + reason + ')',
  ]) {
    const text = report
      .replace(reason, '')
      .replace('## 现金', formatted + '\n## 现金');
    assert.equal(
      auditProse(text, sections.slice(0, 1), false, checks.slice(0, 1), null)
        .status,
      'failed',
    );
  }
  assert.equal(
    auditProse(report, sections, false, checks, links, [report.split('\n')[2]])
      .status,
    'failed',
  );
});

test('even a cited gap must explain which comparison is missing and what cannot be inferred', () => {
  const gap =
    '## 出货\n资料未披露分渠道销量[1]。\n无法区分渠道补库和实际消费。';
  const entry = {
    line: 2,
    interpretationLine: 3,
    counterChecks: [],
    treatment: 'evidence_gap',
    argument: {
      reason: '资料未披露分渠道销量',
      judgment: '无法区分渠道补库和实际消费',
      challenge: '',
    },
  };
  const inspect = (text, check) =>
    auditProse(text, sections.slice(0, 1), false, [check], null);
  const ok = inspect(gap, entry);
  assert.equal(ok.gaps, 1);
  assert.equal(ok.analyzed, 0);
  for (const [old, substitute] of [
    ['无法区分', '可以区分'],
    ['未披露', '已披露'],
  ]) {
    assert.equal(
      inspect(
        gap.replace(old, substitute),
        JSON.parse(JSON.stringify(entry).replace(old, substitute)),
      ).status,
      'failed',
    );
  }
});

test('an event digest is still a digest after adding length, numbers and a generic verdict', () => {
  const news = [
    '据当地媒体报道，园区宣布将建设示范生产基地并配套部署供应链系统[1]。',
    '公司发布新一轮扩产计划并宣布筹建全资子公司[2]。行业前景广阔。',
  ];
  assert.ok(digestIssue(news));
  assert.ok(
    digestIssue([
      'The group reported sales of 50.5 in March.',
      'The company announced a second factory in 2025.',
    ]),
  );
  assert.equal(
    digestIssue([...news, '即便按期投产，产能也受制于关键设备的交付进度。']),
    false,
  );
  const facts = {
    line: 2,
    counterChecks: [],
    treatment: 'analysis',
    interpretationLine: 2,
    argument: {
      judgment: '园区宣布将建设示范生产基地',
      reason: '公司发布新一轮扩产计划',
      challenge: '配套部署供应链系统',
    },
  };
  const result = auditProse(
    ['## 出货', ...news].join('\n'),
    sections.slice(0, 1),
    '写2000字',
    [facts],
    null,
  );
  assert.equal(result.status, 'failed');
  assert.match(result.issues.join(' '), /转述/);
});

test('briefs still require reasoning, but a single concise answer need not add a third excerpt', () => {
  const text =
    '## 出货\nSales are a weak demand signal because dealers can restock with flat sell-through [1].';
  const entry = {
    line: 2,
    counterChecks: [],
    treatment: 'analysis',
    interpretationLine: 2,
    argument: {
      judgment: 'Sales are a weak demand signal',
      reason: 'dealers can restock with flat sell-through',
      challenge: '',
    },
  };
  const inspect = (request) =>
    auditProse(text, sections.slice(0, 1), request, [entry], null);
  assert.equal(inspect(true).status, 'verified');
  assert.equal(inspect(false).status, 'failed');
});

test('missing reviews never earn a pass and reused sources warn without requiring citation padding', () => {
  const text = report + '[1][2]';
  const result = auditProse(text, sections, false, undefined, undefined);
  assert.equal(result.status, 'failed');
  assert.match(result.warnings.join(' '), /高度重合/);
  assert.equal(audit(text).status, 'verified');
});

test('a leading executive judgment cannot supply the conclusion for a longer manuscript', () => {
  for (const heading of ['综合判断：销量', '结论摘要', 'Conclusions']) {
    const text =
      report.replace('## 出货', '## ' + heading) +
      '\n## 附录：来源\n更多资料[4]。';
    const chapters = chapterLines(text, [
      { ...sections[0], section: heading },
      sections[1],
      { ...sections[0], section: '附录：来源', role: 'supplement' },
    ]);
    const scope = narrativeScope(chapters, false);
    assert.deepEqual(scope.closingLines, [5, 6, 7]);
    assert.deepEqual(scope.premiseLines, [[2], [5]]);
  }
});

test('check the actual spans of editorial excerpts, not just whole-string containment', () => {
  const entries = structuredClone(checks);
  entries[0].argument.reason = '补库存也会推高当期出货。若终端销量';
  assert.match(audit(report, entries).issues.join(' '), /重叠/);
});

test('a single paragraph of announcements cannot bypass digest detection', () => {
  assert.ok(
    digestIssue(['园区宣布建设新厂[1]。公司公告将新增员工[2]。行业前景广阔。']),
  );
  assert.ok(
    digestIssue([
      'Sales grew, the group reported. It announced another expansion.',
    ]),
  );
  assert.ok(
    !digestIssue(['园区宣布建设新厂[1]。若设备交付延期，产量可能下降。']),
  );
});

test('carry complete sentences, citation locators and qualifications into subsequent groups', () => {
  const first = '两个部门的首次观测均来自同一片区[1]（PDF 第 12 页）。';
  const second =
    '同一批样本'.repeat(42) + '，因此不宜直接合并[2]（PDF 第 43 页）。';
  const third =
    '另一批样本'.repeat(52) + '，因此难以归因于该计划[3] (PDF p. 12).';
  const conclusion = '若对照区也出现类似趋势，该解释将被削弱。';
  const text = ['## 出货', first + second, third + ' ' + conclusion].join('\n');
  const memory = argumentMemory(text, sections.slice(0, 1))[0];
  assert.equal(memory.finding, first);
  assert.equal(memory.comparison, third);
  assert.equal(memory.consequence, conclusion);
});

test('detect copied paragraphs and sentence pairs within groups, across groups and after review', () => {
  const paragraph =
    '同一批客户在首次公开报价之后将订单提前到上季度[1]（PDF 第 9 页）。这说明订单增长的部分原因可能是采购前置，而非需求扩大。';
  const copy = paragraph
    .replace('[1]（PDF 第 9 页）', '[2] (PDF p. 16)')
    .replace('，', ', ');
  for (const [text, prior] of [
    [paragraph + '\n\n' + copy],
    ['## 采购\n' + copy, paragraph],
    [paragraph + copy],
    ['结论还需验证。' + copy + '未来仍需比较。', paragraph],
  ])
    assert.match(repeatedProseIssues(text, prior).join(' '), /重复/);
  assert.match(
    audit(report + '\n' + paragraph + '\n' + copy).issues.join(' '),
    /重复/,
  );
});

test('different periods, values, short facts and protected material can recur', () => {
  const line =
    '同一批客户在2024年首次公开报价之后将订单提前到上季度，原因是销售单价变化了1.23%[1]。';
  for (const text of [
    line.replace('2024', '2025'),
    line.replace('1.23', '123'),
    line.replace('1.23', '-1.23'),
    '> ' + line,
    '| ' + line + ' |',
    '~~~\n' + line + '\n~~~',
    '本年销售继续增长[1]。\n本年销售继续增长[2]。',
    line + '真实需求仍难评估。',
  ])
    assert.deepEqual(repeatedProseIssues(text, line), [], text);
  assert.deepEqual(repeatedProseIssues(line + '\n' + line, '', [line]), []);
});

test('detect a complete repeated numerical table after reordering rows and realigning Markdown', () => {
  const header =
    '| 公司 | 报告期间 | 营业收入同比（%） | 经营活动现金流量净额同比（%） | 依据 |';
  const rows = [
    '| 甲 | 2026年1—6月 | 178.67 | 531.47 | [22]（PDF 第 6 页） |',
    '| 乙 | 2025年全年 | 16.5 | -11.4 | [18]（PDF 第 25 页） |',
    '| 乙 | 2026年7—9月 | 28.1 | 23.1 | [11]（PDF 第 3 页） |',
  ];
  const first = [header, '|---|---|---:|---:|---|', ...rows].join('\n');
  const next = [
    header.replace('报告期间', '报告期'),
    '| :--- | --- | --- | :---: | --- |',
    rows[2],
    rows[0],
    rows[1],
  ].join('\n');
  const text = first + '\n\n## 现金\n' + next;
  assert.match(
    repeatedProseIssues(text).join(' '),
    /第 8–12 行与第 1–5 行.*重复.*删除后表/,
  );
  assert.match(
    repeatedProseIssues(next, first).join(' '),
    /与前文第 1–5 行.*数表/,
  );
  assert.match(audit(report + '\n' + text).issues.join(' '), /数表完全重复/);
  for (const different of [
    next.replace('2026年', '2025年'),
    next.replace('同比（%）', '同比（百分点）'),
    next.replace('甲', '丙'),
    next.replace('-11.4', '11.4'),
    next.replace('28.1', '28.2'),
    next.replace('[22]', '[12]'),
    next.replace('第 6 页', '第 7 页'),
    next + '\n' + rows[0],
    next.slice(0, next.lastIndexOf('\n')),
    '~~~markdown\n' + next + '\n~~~',
  ])
    assert.deepEqual(repeatedProseIssues(different, first), [], different);
  const blank = first.replaceAll(/-?\d+\.\d+/g, '未披露');
  assert.deepEqual(repeatedProseIssues(blank, blank), []);
  assert.deepEqual(repeatedProseIssues(text, '', [first]), []);
  const inline = '地区 | 占比\n---|---:\n北区 | 20%[1]\n南区 | 80%[2]';
  assert.equal(repeatedProseIssues(inline, inline).length, 1);
  assert.deepEqual(
    repeatedProseIssues(inline.replace('[2]', '[3]'), inline),
    [],
  );
  assert.deepEqual(
    repeatedProseIssues(inline.replace(/^/gm, '    '), inline),
    [],
  );
});

test('reject extra chapters and cut-off sections without forbidding a title or real subheadings', () => {
  const headings = ['出货', '现金'];
  const inspect = (text) => outlineIssues(text, headings, headings);
  assert.deepEqual(
    inspect('# 简报\n' + report.replace('## 出货', '## 出货\n### 交付对照')),
    [],
  );
  for (const text of [
    report + '\n## 偏题\n另起话题。',
    report + '\n### 后续含义',
    report + '\n~~~text\n未关闭',
    report + '\n该结果表明，',
    report.replace('## 现金', '最终将取决于[12\n## 现金'),
    report + '\n资料显示回款延迟[3]（PDF 第 1',
  ])
    assert.ok(inspect(text).length, text);
});

test('an interpretation can repeat the words of a previous question when the chosen line contains both excerpts', () => {
  const manuscript = [
    '## 采购',
    '项目审议时提出两个问题，交付周期明显拉长时是否应当推迟采购，需求回落时如何处理[1]。',
    '我们认为应当推迟采购，因为交付周期明显拉长将使关键设备错过生产旺季。若能锁定交期，判断将改变。',
    '另一个风险是需求回落后出现存货积压。',
  ].join('\n');
  const review = (interpretationLine) =>
    auditProse(
      manuscript,
      [{ ...sections[0], section: '采购' }],
      '完整报告',
      [
        {
          line: 2,
          interpretationLine,
          counterChecks: [],
          treatment: 'analysis',
          argument: {
            judgment: '应当推迟采购',
            reason: '交付周期明显拉长',
            challenge: '若能锁定交期，判断将改变',
          },
        },
      ],
      null,
    );
  const correct = review(3);
  assert.equal(correct.status, 'verified', correct.issues.join(' '));
  assert.equal(correct.results[0].judgmentLine, 3);
  assert.equal(correct.results[0].reasonLine, 3);
  assert.notEqual(review(4).status, 'verified');
});
