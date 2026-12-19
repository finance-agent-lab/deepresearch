import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditProse,
  argumentMemory,
  chapterLines,
  digestIssue,
  narrativeScope,
} from '../src/lib/agents/search/reportProse.ts';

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
  return auditProse(text, sections, '行业深度研究', entries, bridge);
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

test('neither self-reference, repeated evidence nor an appendix can substitute for cross-chapter synthesis', () => {
  const text = report + '[4]\n## 附录\n另一组客户样本没有这一现象[5]。';
  const scope = narrativeScope(
    chapterLines(text, [...sections, { section: '附录' }]),
    '深度',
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
      auditProse(text, sections.slice(0, 1), '深度', checks.slice(0, 1), null)
        .status,
      'failed',
    );
  }
  assert.equal(
    auditProse(report, sections, '深度', checks, links, [report.split('\n')[2]])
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
    treatment: 'evidence_gap',
    argument: {
      reason: '资料未披露分渠道销量',
      judgment: '无法区分渠道补库和实际消费',
      challenge: '',
    },
  };
  const inspect = (text, check) =>
    auditProse(text, sections.slice(0, 1), '深度', [check], null);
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
  assert.equal(inspect('A brief answer').status, 'verified');
  assert.equal(inspect('Write a full report').status, 'failed');
});

test('legacy reviews never earn a pass and reused sources warn without requiring citation padding', () => {
  const text = report + '[1][2]';
  const result = auditProse(text, sections, '深度', undefined, undefined);
  assert.equal(result.status, 'legacy');
  assert.match(result.warnings.join(' '), /高度重合/);
  assert.equal(audit(text).status, 'verified');
});
