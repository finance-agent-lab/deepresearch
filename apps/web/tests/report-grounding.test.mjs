import test from 'node:test';
import assert from 'node:assert/strict';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import {
  chapterLines,
  contrastIssue,
} from '../src/lib/agents/search/reportProse.ts';

const sources = [
  {
    metadata: { evidenceType: 'excerpt' },
    content:
      '[网页 第 2 段]\n本批样品已经通过高温测试。\n[网页 第 3 段]\n尚未做低温试验。',
  },
  {
    metadata: { evidenceType: 'excerpt' },
    content:
      '[PDF 第 3 页]\n本次测试覆盖东区的两个场地。\n[PDF 第 7 页]\n低温下的失效率依然偏高。',
  },
];
const text = [
  '## 测试范围',
  '公告显示，高温测试已通过 [1]。东区有两个场地参与 [2]（PDF 第 3 页）。',
  '## 可否推广',
  '后续研究发现低温下失效率偏高 [2]（PDF 第 7 页）。',
  '高温测试通过 [1]，却不能推出低温运行稳定。测点的材料差异也可能干扰比较。',
  '应固定材料并交叉改变温度。若差异跟随温度反转，优先排查温控设计。若差异留在同一测点，场地条件更值得复查。',
].join('\n');
const checks = [
  {
    id: 1,
    line: 2,
    claim: '高温测试已通过',
    quote: '本批样品已经通过高温测试',
  },
  {
    id: 2,
    line: 2,
    claim: '东区有两个场地参与',
    quote: '本次测试覆盖东区的两个场地',
  },
  {
    id: 3,
    line: 4,
    claim: '低温下失效率偏高',
    quote: '低温下的失效率依然偏高',
  },
];

test('one representative claim per distinct source-page has to match a cited sentence and a contiguous original passage', () => {
  const audit = citationReview(text, sources);
  assert.deepEqual(
    audit.targets.map((t) => [t.page, t.lines]),
    [
      [0, [2, 5]],
      [3, [2]],
      [7, [4]],
    ],
  );
  assert.deepEqual(audit.verify(checks), []);
  for (const edit of [
    { claim: '东区有两个场地参与' },
    { claim: '本批样品' },
    { line: 6 },
    { id: 2 },
    { id: 123 },
    { quote: '本批样品已经通过高温测试。尚未做低温试验。' },
    { quote: '本批样品已经通过低温测试' },
    { quote: '[网页 第 2 段]' },
  ])
    assert.ok(
      audit.verify([{ ...checks[0], ...edit }, ...checks.slice(1)]).length,
      JSON.stringify(edit),
    );
  assert.ok(
    audit.verify([
      checks[0],
      { ...checks[1], quote: checks[2].quote },
      checks[2],
    ]).length,
  );
  assert.ok(audit.verify(checks.slice(1)).length);
  assert.ok(audit.verify(checks.concat(checks[0])).length);
  assert.ok(
    citationReview(text.replace('第 3 页', '第 5 页'), sources).issues.length,
  );
});

test('uncited attributions, relabelled quotations, snippets and hidden citations cannot borrow support from another sentence', () => {
  for (const line of [
    '公司披露，试验成功。测试范围有限 [1]。',
    'The study found that reliability rose. Other results are inconclusive [1].',
    '样品已经通过认证。低温表现待核 [1]。',
    '公告称“样品符合所有要求” [1]。',
    '资料称“低温下的失效率依然偏高” [2]（PDF 第 3 页）。',
    '公司宣布，试验成功 [1](https://example.org)。',
    '海关数据转述所示的进口增长很快。',
  ])
    assert.ok(citationReview(line, sources).issues.length, line);
  for (const line of [
    '如果公司披露，仍要核对样本范围。',
    '这不能说明样品已经通过认证。',
    '即使已经通过认证，也未必适合低温。',
    '公告称“本批样品已经通过高温测试。” [1]。',
    '资料称“低温下的失效率依然偏高” [2]（PDF 第 7 页）。',
    '合同尚未签署，客户也未安排验收。',
    '要判断订单质量，须核对已验收设备的数量和序列号。',
    '~~~text\n公告显示项目已经交付。[99]\n~~~',
  ])
    assert.deepEqual(citationReview(line, sources).issues, [], line);
  const sample = '试验结果为阳性 [1]。';
  for (const metadata of [
    { evidenceType: 'snippet' },
    { evidenceType: 'excerpt', method: 'vision' },
  ]) {
    const source = { ...sources[0], metadata };
    assert.ok(citationReview(sample, [source]).issues.length);
  }
  const marked = '[OCR 待核] 本批样品已经通过高温测试 [1]。';
  const provisional = [
    { ...sources[0], metadata: { evidenceType: 'excerpt', method: 'ocr' } },
  ];
  assert.deepEqual(citationReview(marked, provisional).issues, []);
  assert.deepEqual(citationReview(sample, sources, [sample]).targets, []);
});

test('a rival and a test with different consequences must be in the saved argument, not in notes or captions', () => {
  const chapters = chapterLines(text, [
    { section: '测试范围' },
    { section: '可否推广' },
  ]);
  const contrast = {
    observationLine: 2,
    alternative: '测点的材料差异也可能干扰比较',
    test: '固定材料并交叉改变温度',
    firstOutcome: '优先排查温控设计',
    secondOutcome: '场地条件更值得复查',
  };
  assert.equal(contrastIssue(text, chapters, contrast), undefined);
  assert.ok(contrastIssue(text, chapters, null));
  for (const edit of [
    { observationLine: 6 },
    { firstOutcome: '需要持续观察' },
    { test: '换一组设备重新测试' },
    { secondOutcome: contrast.firstOutcome },
    { secondOutcome: '东区有两个场地参与' },
    { firstOutcome: '固定材料并交叉' },
    { alternative: '原始样本数量不够大' },
  ])
    assert.ok(
      contrastIssue(text, chapters, { ...contrast, ...edit }),
      JSON.stringify(edit),
    );
});

test('a precursor is not proof of implementation, a new production line or a duplicate award', () => {
  const examples = [
    [
      '甲公司列为第一中标候选人，评标结果公示。',
      '甲公司已中标',
      '甲公司已中标，收到项目中标通知书。',
    ],
    [
      '该设备采购项目的中标人为甲公司。',
      '甲公司已正式签约',
      '甲公司中标后已正式签署合同。',
    ],
    [
      '采购预算经审批后进行招标。',
      '该设备已经通过验收',
      '招标采购的设备已通过验收。',
    ],
    [
      '企业披露产品进展顺利，样品正在验证。',
      '该产品已量产',
      '企业确认产品已量产。',
    ],
    ['新能源汽车产量同比增长。', '新能源车型扩产', '车企扩产后增加了产能。'],
    [
      '工厂设计了一套新的生产方案。',
      '工厂重排了装配流程',
      '工厂设计了一套新的生产方案，随后重排了装配流程。',
    ],
    [
      '团队拟定了改造计划。',
      '企业已采用新方案',
      '团队拟定了改造计划，企业已采用新方案。',
    ],
    [
      '项目名称相同，编号隐去。',
      '另一条公告是同名转载',
      '页面写明转载自原公告。',
    ],
  ];
  const review = (content, phrase) =>
    citationReview(phrase + ' [1]。', [
      { content, metadata: { evidenceType: 'excerpt' } },
    ]).issues;
  for (const [before, claim, after] of examples) {
    assert.ok(review(before, claim).length, claim);
    assert.deepEqual(review(after, claim), [], claim);
    assert.deepEqual(review(before, '不能据此确认' + claim), [], claim);
  }
  assert.deepEqual(
    citationReview('已签约容量与已交付容量含义不同。', []).issues,
    [],
  );
  assert.deepEqual(
    review('工厂设计了一套新的生产方案。', '工厂计划重排生产流程'),
    [],
  );
  assert.deepEqual(
    citationReview('请说明中标、正式签约、按期交付各自的时间。', []).issues,
    [],
  );
});

test('denials and targets cannot by themselves certify completed work', () => {
  const audit = (content) =>
    citationReview('该产品已量产 [1]。', [
      { content, metadata: { evidenceType: 'excerpt' } },
    ]).issues;
  assert.ok(audit('该产品正在验证，尚未量产。').length);
  assert.ok(audit('试产期间预计明年实现量产。').length);
  assert.deepEqual(
    audit('试产期间预计明年实现量产。经过验证，年末提前量产。'),
    [],
  );
  assert.ok(citationReview('该工厂扩产带来新增订单。', []).issues.length);
  assert.deepEqual(
    citationReview('尚未看到该公司扩产带来新增订单。', []).issues,
    [],
  );
});

const excerpt = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
test('delivery, acceptance and contracting are separate events of the named actor', () => {
  const review = (source, claim) =>
    citationReview(claim + '[1]。', [excerpt(source)]);
  const delivered = '甲公司中标后已完成设备交付，尚未通过验收。';
  assert.deepEqual(review(delivered, '甲公司已完成交付').issues, []);
  for (const source of [
    delivered,
    '甲公司中标后未通过验收。',
    '甲公司已交付，计划下月通过验收。',
    '甲公司已完成交付。乙公司已通过验收。',
    '甲公司已通过验收的说法尚未得到证实。',
    '该公告未证实甲公司已通过验收。',
  ])
    assert.ok(review(source, '甲公司已通过验收').issues.length, source);
  assert.deepEqual(
    review(delivered + '甲公司随后通过验收。', '甲公司已通过验收').issues,
    [],
  );
  for (const split of ['，', '。', '。\n[网页 第 2 段]\n']) {
    const source =
      '[网页 第 1 段]\n甲公司中标后尚未签署合同' + split + '乙公司已签署合同。';
    assert.ok(review(source, '甲公司已签署合同').issues.length, source);
    assert.deepEqual(review(source, '乙公司已签署合同').issues, []);
  }
  for (const phrase of [
    '甲公司已通过验收的说法尚未得到证实',
    '原文未证实甲公司已通过验收',
    '甲公司已签署合同的说法有待核实',
    '如果甲公司已完成交付，仍需核对验收安排',
  ]) {
    assert.deepEqual(review(delivered, phrase).issues, [], phrase);
    assert.deepEqual(citationReview(phrase + '。', []).issues, [], phrase);
  }
});

test('a second material observation on one page needs its own matching claim and status quote', () => {
  const delivery = '甲公司已完成设备交付。';
  const acceptance = '甲公司随后通过验收。';
  const records = [excerpt(delivery + acceptance)];
  const first = { id: 1, line: 1, claim: '甲公司已完成交付', quote: delivery };
  for (const sep of ['[1]。\n', '[1]。', '，']) {
    const body = '甲公司已完成交付' + sep + '甲公司已通过验收[1]。';
    const audit = citationReview(body, records);
    assert.equal(audit.targets.length, 2, body);
    const second = {
      id: 2,
      line: sep.includes('\n') ? 2 : 1,
      claim: '甲公司已通过验收',
      quote: acceptance,
    };
    assert.deepEqual(audit.verify([first, second]), [], body);
    assert.ok(audit.verify([first]).length, 'legacy page-level check');
    assert.ok(
      audit.verify([first, { ...second, quote: delivery }]).length,
      body,
    );
    assert.ok(
      audit.verify([first, { ...second, claim: first.claim }]).length,
      body,
    );
  }
  const same = '甲公司已完成交付[1]。';
  assert.deepEqual(
    citationReview(same + same, records).targets.map((t) => t.focus.sentence),
    [1, 2],
  );
  const local = citationReview('甲公司已完成交付[1]，甲公司已通过验收[2]。', [
    excerpt(delivery),
    excerpt(acceptance),
  ]);
  assert.deepEqual(
    local.verify([
      first,
      { id: 2, line: 1, claim: '甲公司已通过验收', quote: acceptance },
    ]),
    [],
  );
});

test('focus follows each research observation, without spending a target on an identical source sentence', () => {
  const source = excerpt('东区有两个观测点。西区的观测未完成。');
  const report =
    '研究发现东区有两个观测点[1]。研究指出西区的观测还没完成[1]。东区有两个观测点[1]。';
  const audit = citationReview(report, [source]);
  assert.deepEqual(
    audit.targets.map((t) => t.focus.sentence),
    [1, 2],
  );
  const check = {
    id: 1,
    line: 1,
    claim: '东区有两个观测点',
    quote: '东区有两个观测点。',
  };
  const second = {
    id: 2,
    line: 1,
    claim: '西区的观测还没完成',
    quote: '西区的观测未完成。',
  };
  assert.deepEqual(audit.verify([check, second]), []);
  assert.match(
    audit.verify([check, { ...check, id: 2 }]).join(' '),
    /sentence 2 only.*@c/,
  );
});
