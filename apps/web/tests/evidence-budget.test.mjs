import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceContext,
  passageSource,
  selectEvidence,
} from '../src/lib/agents/search/evidence.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import { evidencePassages } from '../src/lib/utils/pdfEvidence.ts';

const query = '样本公司 2025年 年度报告 现金流';
const page = (n, body) => `[PDF 第 ${n} 页]\n${body}`;
const filing = (id, content, metadata = {}) => ({
  content,
  metadata: {
    query,
    title: '样本公司 2025年度报告',
    url: `https://example.org/${id}.pdf`,
    evidenceType: 'excerpt',
    ...metadata,
  },
});

test('a pre-publication warning survives compression as metadata without inventing a quotable passage', () => {
  const opening = page(
    1,
    [
      'DEPARTMENT OF EXAMPLE',
      'ACTION: Interim final rule; request for comments.',
      'SUMMARY: The agency released an earlier rule. '.repeat(55),
    ].join('\n'),
  );
  const notice = page(
    1,
    [
      'The agency submitted the rule for publication. This is',
      'a pre-publication internet version of the rule and is not the official version',
      'of the rule for the purpose of calculating a deadline.',
    ].join('\n'),
  );
  const raw = filing('rule', opening + '\n\n' + notice, {
    query: 'agency rule',
    title: 'BILLING CODE',
    url: 'https://agency.gov/rules/original',
  });
  const peers = Array.from({ length: 11 }, (_, i) =>
    filing(
      i,
      page(1, 'Published statute ' + i + '. ' + 'Law text. '.repeat(360)),
      {
        url: 'https://agency.gov/rules/' + i,
        query: 'agency rule',
      },
    ),
  );
  const selected = selectEvidence([[...peers, raw]], 'speed').at(-1);
  const status = {
    version: 'pre-publication',
    officialVersion: false,
    noticePage: 1,
  };
  assert.equal(selected.metadata.url, raw.metadata.url);
  assert.equal(selected.metadata.excerptReduced, true);
  assert.deepEqual(selected.metadata.publicationStatus, status);
  assert.doesNotMatch(selected.content, /pre-publication|official version/);
  assert.ok(
    evidencePassages(selected).every(
      (part) => part.page === 1 && opening.includes(part.text),
    ),
  );
  assert.equal(raw.metadata.publicationStatus, undefined);
  assert.equal(raw.content, opening + '\n\n' + notice);
  for (const source of [raw, selected]) {
    const context = JSON.parse(evidenceContext([source], 96));
    assert.deepEqual(context.publicationStatus, status);
    assert.deepEqual(passageSource(source).publicationStatus, status);
    assert.ok(context.content.length <= 96);
    assert.doesNotMatch(context.content, /pre-publication|official version/);
  }
});

test('only an explicit source version or proposal marks a document and never supplies an effective date', () => {
  const record = (body, metadata = {}) =>
    filing('rule', page(1, body), {
      title: 'DRAFT RULE (征求意见稿)',
      query: 'draft rule pre-publication 2026 草案',
      ...metadata,
    });
  const status = (source) =>
    selectEvidence([[source]], 'quality')[0].metadata.publicationStatus;
  for (const [text, version] of [
    ['This is a prepublication copy of the rule.', 'pre-publication'],
    ['PRE-PUBLICATION VERSION\nRule text', 'pre-publication'],
    ['This document is a draft.', 'draft'],
    ['安全管理规定（征求意见稿）', 'draft'],
    ['《安全管理办法（草案）》', 'draft'],
    ['本办法为草案。', 'draft'],
    ['ACTION: Notice of proposed rulemaking.', 'proposed rule'],
  ])
    assert.deepEqual(status(record(text)), { version, noticePage: 1 });
  assert.deepEqual(status(record('This copy is not the official version.')), {
    version: 'unofficial',
    officialVersion: false,
    noticePage: 1,
  });
  assert.deepEqual(
    status(
      record(
        'This is a pre-publication version. It is not the official version.',
      ),
    ),
    {
      version: 'pre-publication',
      officialVersion: false,
      noticePage: 1,
    },
  );
  for (const source of [
    record('ACTION: Interim final rule; request for comments.'),
    record('This document is not a draft. The prior draft was withdrawn.'),
    record('The agency consulted on a pre-publication version of the rule.'),
    record('The earlier file read: “This is not the official version.”'),
    record('关于安全管理规定（征求意见稿）的情况说明'),
    record('本规定已获通过。起草阶段曾公开征求意见。'),
    record('This is a pre-publication\n\n' + page(2, 'copy of the rule.')),
    record('[OCR 待核]\nThis is not the official version.'),
    record('This document is a draft.', { method: 'vision' }),
    record('This document is a draft.', { unverified: true }),
  ]) {
    assert.equal(status(source), undefined);
    assert.equal(passageSource(source).publicationStatus, undefined);
    assert.equal(
      JSON.parse(evidenceContext([source])).publicationStatus,
      undefined,
    );
  }
});

test('a second budget pass keeps cash flow on the final page of all 30 filings', () => {
  const value = (id) => `经营活动产生的现金流量净额 ${id}.66 万元`;
  const cash = (id) => page(8, '单位：万元\n' + value(id));
  const sources = Array.from({ length: 30 }, (_, i) => {
    const id = i + 1;
    const full = [
      ...Array.from({ length: 6 }, (_, j) =>
        page(
          j + 1,
          '样本公司 2025年 年度报告\n' +
            `主营业务收入 ${id}.66 万元。`.repeat(36),
        ),
      ),
      page(7, '报告风险及说明。'.repeat(18)),
      cash(id),
    ].join('\n\n');
    return filing(id, selectExcerpt(full, query, 4000));
  });
  const batches = Array.from({ length: 5 }, (_, i) =>
    sources.slice(i * 6, i * 6 + 6),
  );
  const selected = selectEvidence(batches, 'quality');
  assert.equal(selected.length, sources.length);
  assert.ok(selected.reduce((n, s) => n + s.content.length, 0) <= 48000);
  const audit = createNumberAudit(selected, query, true);
  for (const [index, source] of selected.entries()) {
    const id =
      sources.findIndex((s) => s.metadata.url === source.metadata.url) + 1;
    assert.ok(source.content.includes(cash(id)));
    assert.ok(evidencePassages(source).every((p) => p.page && !p.needsReview));
    assert.deepEqual(audit(`${value(id)} [${index + 1}]（PDF 第 8 页）。`), []);
    const preview = JSON.parse(evidenceContext([source], 700)).content;
    assert.ok(preview.includes(cash(id)) && preview.length <= 700);
  }
});

test('a split row retains its same-page denomination and year header under pressure', () => {
  const row = '经营活动产生的现金流量净额   890.66   123.55';
  const header = page(8, '单位：万元\n项目   2025 年   2024 年');
  const table = header + '\n\n' + page(8, row);
  const other = page(1, query + '。'.repeat(42));
  const content = other + '\n\n' + table;
  const compact = selectExcerpt(content, query, 120);
  assert.equal(compact, table);
  const audit = createNumberAudit([filing(1, compact)], query, true);
  assert.deepEqual(
    audit('2025年经营现金流890.66万元 [1]（PDF 第 8 页）。'),
    [],
  );
  assert.ok(audit('2025年经营现金流890.66元 [1]（PDF 第 8 页）。').length);
  const nextPage = page(9, row);
  assert.equal(selectExcerpt(header + '\n\n' + nextPage, query, 60), nextPage);
});

test('the original annual revenue panel survives a wrapped net-assets label and two budget passes', () => {
  const question = '样本企业 300123 2025年报 分部信息 现金流量表';
  const cover = page(
    1,
    '样本企业股份有限公司 2025 年年度报告摘要\n证券代码：300123',
  );
  const panel = [
    '单位：万元',
    '2025 年末   2024 年末   本年末比上年末增减   2023 年末',
    '总资产   220,000.00   200,000.00   10.00%   180,000.00',
    '归属于上市公司股东',
    '的净资产   99,000.00   90,000.00   10.00%   85,000.00',
    '2025 年   2024 年   本年比上年增减   2023 年',
    '营业收入   125,000.00   100,000.00   25.00%   95,000.00',
  ].join('\n');
  const reconstructed =
    '表格 | 营业收入 | 2025 年：125,000.00 | 2024 年：100,000.00';
  const full = [
    cover,
    ...Array.from({ length: 10 }, (_, i) =>
      page(i + 2, '样本企业 2025 年报 业务信息\n' + '一般须知'.repeat(120)),
    ),
    page(12, panel + '\n' + reconstructed),
  ].join('\n\n');
  const first = selectExcerpt(full, question, 4000);
  const others = Array.from({ length: 11 }, (_, i) =>
    filing(i, page(1, '营业收入'.repeat(800))),
  );
  const selected = selectEvidence(
    [[...others, filing(12, first, { query: question })]],
    'speed',
  ).at(-1);
  assert.ok(selected.content.length <= 800);
  assert.ok(selected.content.includes(cover));
  assert.ok(selected.content.includes(page(12, panel)));
  const check = (content) =>
    createNumberAudit([{ ...selected, content }], question, true);
  const verify = check(selected.content);
  const claim = '2025年营业收入125000万元[1]（PDF 第 12 页）。';
  assert.deepEqual(verify(claim), []);
  assert.ok(verify(claim.replace('2025', '2024')).length);
  assert.ok(verify(claim.replace('万元', '元')).length);
  assert.ok(verify(claim.replace('第 12 页', '第 1 页')).length);
  assert.ok(check(page(12, reconstructed))(claim).length);
  assert.ok(
    check(page(12, panel.replace('的净资产', '的其他项目')))(claim).length,
  );
});

test('fallback clipping preserves review warnings and never invents a location', () => {
  const early = '前文。'.repeat(400);
  const cash = '经营活动产生的现金流量净额 739.66 万元';
  for (const warning of [
    '[OCR 待核]',
    '[视觉识别 待核]',
    '[文字层损坏 待核]',
  ]) {
    const item = filing(1, page(6, warning + '\n' + early + '\n' + cash));
    const clipped = JSON.parse(evidenceContext([item], 700));
    assert.ok(clipped.content.startsWith(page(6, warning)));
    assert.equal(clipped.pdfNeedsReview, true);
    assert.ok(!clipped.content.includes(cash));
  }
  const article = filing(2, '[网页 第 21 段]\n' + early + '\n' + cash);
  assert.ok(
    JSON.parse(evidenceContext([article], 700)).content.startsWith(
      '[网页 第 21 段]',
    ),
  );
  for (const metadata of [
    { query: '' },
    { unverified: true },
    { method: 'ocr' },
  ]) {
    const item = filing(3, page(5, early) + '\n\n' + page(8, cash), metadata);
    const clipped = JSON.parse(evidenceContext([item], 700)).content;
    assert.ok(clipped.startsWith(page(5, '前文。')) && !clipped.includes(cash));
  }
  const huge = filing(4, page(9, '营业收入' + '7'.repeat(2000)));
  const fallback = JSON.parse(evidenceContext([huge], 700)).content;
  assert.equal(fallback, page(9, '营业收入…'));
  const first = page(1, '说明'.repeat(300));
  const clippedPage = filing(5, first + '\n\n' + page(2, early), { query: '' });
  assert.equal(
    JSON.parse(evidenceContext([clippedPage], first.length + 16)).content,
    first + '…',
  );
});

test('public mirrors yield scarce slots to distinct evidence without merging records', () => {
  const prefix = page(1, '相同披露材料。'.repeat(24));
  const full = filing(1, prefix + '\n\n' + page(9, '营业收入 8.90 万元'));
  const mirror = filing(2, full.content);
  const shorter = filing(3, prefix + '\n…');
  const files = [4, 5].map((id) =>
    filing(id, full.content, {
      url: 'file_id://' + id,
      fileId: String(id),
    }),
  );
  const conflict = filing(6, full.content, { evidenceRole: 'conflict' });
  const fresh = Array.from({ length: 8 }, (_, i) =>
    filing(7 + i, page(1, '新资料 ' + i)),
  );
  const early = [full, mirror, shorter, ...files, conflict];
  const selected = selectEvidence([[...early, ...fresh]], 'speed');
  const urls = (list) => list.map((s) => s.metadata.url);
  assert.deepEqual(urls(selected), urls([full, ...files, conflict, ...fresh]));
  assert.deepEqual(urls(selectEvidence([early], 'quality')), urls(early));
});

test('a narrow investor record budget keeps a technical answer and its qualifications on their original pages', () => {
  const question = '样本股份 投资者关系活动记录 2026年7月 光刻胶 加仑 交付';
  const cover =
    '样本股份投资者关系活动记录表\n2026 年 7 月\n参与单位名称\n' +
    '投资机构与会名单\n'.repeat(54);
  const answer =
    '问   1：光刻胶进展如何？\n答：已有部分产品取得批量订单。' +
    '交付仍有条件。'.repeat(27);
  const next =
    '另有产品仍在加仑样测试，光刻胶交付取决于客户验证。' +
    '产能仍在爬坡。'.repeat(39);
  const unrelated =
    '问 2：其他业务？\n答：' + '其他投资项目目前仍在论证。'.repeat(25);
  const raw = [
    page(1, cover + '\n' + answer),
    page(2, next + '\n' + unrelated),
  ].join('\n');
  const initial = selectExcerpt(raw, question, 4000);
  const excerpt = selectExcerpt(initial, question, 800);
  assert.ok(excerpt.length <= 800);
  assert.ok(excerpt.includes(page(1, answer)));
  assert.ok(excerpt.includes(page(2, next)));
  assert.doesNotMatch(excerpt, /参与单位名称|问 2/);
  assert.match(
    selectExcerpt(initial, '样本股份 投资者关系活动记录 参与单位名称', 800),
    /参与单位名称/,
  );
});

test('a single product search term can retrieve an investor answer without promoting unverified text', () => {
  const q = '示范股份 2026年 调研纪要 光刻胶';
  const answer = '问1：光刻胶如何验证？\n答：客户仍在评估。';
  const raw = [
    page(1, '示范股份 2026年 调研纪要\n' + '会议介绍'.repeat(20)),
    page(2, answer),
    page(3, '[视觉识别 待核]\n问2：光刻胶？\n答：已验收。'),
  ].join('\n');
  assert.equal(selectExcerpt(raw, q, 60), page(2, answer));
});

test('an independent late query gets a slot before a second article from the same search', () => {
  const early = Array.from({ length: 32 }, (_, i) =>
    filing(i, '观测样本 ' + i, { query: '城区 温度 观测' }),
  );
  const late = filing(33, '郊区记录不支持相同结论。', {
    query: '郊区 温度 对照',
  });
  const table = filing(34, '样本 | 32 | 27', {
    url: 'https://example.gov.cn/table',
  });
  const selected = selectEvidence([[...early, late, table]], 'quality');
  assert.equal(selected.length, 32);
  assert.deepEqual(
    selected.slice(-2).map((s) => s.metadata.url),
    [late.metadata.url, table.metadata.url],
  );
});

test('equally ranked long sources share the remaining quality budget across chapters', () => {
  const sources = Array.from({ length: 32 }, (_, i) =>
    filing(i, page(1, '原始样本' + i + '。' + '观测记录。'.repeat(700)), {
      query: '',
    }),
  );
  let stats;
  const selected = selectEvidence([sources], 'quality', {
    onBudget: (summary) => {
      stats = summary;
    },
  });
  const lengths = selected.map((s) => s.content.length);
  assert.equal(selected.length, 32);
  assert.ok(Math.min(...lengths) >= 1400);
  assert.ok(lengths.reduce((a, b) => a + b, 0) <= 48000);
  assert.equal(stats.reduced.length, 32);
  assert.equal(stats.reduced.at(-1).index, 32);
  assert.equal(stats.reduced.at(-1).before, sources.at(-1).content.length);
  assert.equal(stats.reduced.at(-1).after, lengths.at(-1));
  assert.equal(
    JSON.parse(evidenceContext([selected.at(-1)])).excerptReduced,
    true,
  );
});

test('fallback clipping respects English sentence boundaries before a partial statistic', () => {
  const lead = page(
    2,
    'Early observations. '.repeat(7) + 'The measurement was inconclusive.',
  );
  const source = filing(
    1,
    lead + ' Among sampled firms the rate was 12.33% in 2023.',
    { query: '' },
  );
  const size = lead.length + ' Among sampled firms the rate was 12.'.length + 1;
  assert.equal(JSON.parse(evidenceContext([source], size)).content, lead + '…');
});

test('a smaller budget keeps verified chapter passages on their original web paragraph or PDF page', () => {
  const quote = '在相邻街区重复观测后，差异并不显著。';
  const prior = new Map();
  const sources = Array.from({ length: 32 }, (_, i) => {
    const pdf = i % 2;
    const block = (n, value) =>
      pdf ? page(n, value) : '[网页 第 ' + n + ' 段]\n' + value;
    const blocks = Array.from({ length: 6 }, (_, n) =>
      block(
        n + 1,
        '气象观测 ' + i + ' ' + n + '。' + '树荫温度资料。'.repeat(70),
      ),
    );
    const record = filing(i, [...blocks, block(7, quote)].join('\n\n'), {
      query: '气象观测 树荫温度',
    });
    if (i >= 30) prior.set(record.metadata.url, [quote]);
    return record;
  });
  const selected = selectEvidence([sources], 'quality', { prior });
  assert.ok(selected.at(-2).content.endsWith('[网页 第 7 段]\n' + quote));
  assert.ok(selected.at(-1).content.endsWith(page(7, quote)));
  assert.ok(!selected[0].content.includes(quote));
  assert.ok(selected.reduce((n, s) => n + s.content.length, 0) <= 48000);
});

test('unused budget restores a second chapter quotation from the same source without dropping an earlier passage', () => {
  const first = '城区气温低于郊区的观测记录。';
  const second = '在对照组相同时差异缩小。';
  const lead = '[网页 第 1 段]\n气温记录按同一时期分组。';
  const record = filing(
    'study',
    [
      lead + '温度监测报告'.repeat(90) + '。',
      '[网页 第 6 段]\n' + first + '城市树荫测量。'.repeat(85),
      '[网页 第 24 段]\n' + second + '相关对照结果。'.repeat(85),
    ].join('\n\n'),
    { query: '气温 树荫 测量' },
  );
  const peers = Array.from({ length: 31 }, (_, i) =>
    filing(
      i,
      i < 8
        ? page(1, '营业收入' + i + '。' + '全年财务报表。'.repeat(560))
        : '[网页 第 1 段]\n' +
            '气温记录' +
            i +
            '。' +
            '天气观测。'.repeat(115) +
            '\n\n[网页 第 2 段]\n' +
            '气象站'.repeat(180) +
            '。',
      { query: '气温 记录' },
    ),
  );
  let stats;
  const run = (quotes) =>
    selectEvidence([[...peers, record]], 'quality', {
      prior: new Map([[record.metadata.url, quotes]]),
      onBudget(summary) {
        stats = summary;
      },
    });
  const before = run([first]);
  assert.ok(
    before.at(-1).content.includes(first) &&
      before.at(-1).content.includes(lead),
  );
  assert.ok(!before.at(-1).content.includes(second));
  const after = run([first, second]);
  assert.ok(after.at(-1).content.includes('[网页 第 24 段]\n' + second));
  for (const [i, s] of before.entries()) {
    for (const part of evidencePassages(s)) {
      assert.ok(after[i].content.includes(part.content));
    }
  }
  assert.equal(
    stats.used,
    after.reduce((n, item) => n + item.content.length, 0),
  );
  assert.ok(stats.used <= 48000);
  assert.ok(!stats.reduced.some((row) => row.index === 32));
  assert.equal(after.at(-1).metadata.excerptReduced, undefined);
  assert.deepEqual(run([first, '未曾出现的引文仅供测试。']), before);
});

test('explicit public sources survive query competition, exact mirrors and syndicated copies', () => {
  const body = '同一项目的现场观测显示，降温效果在中午最明显。'.repeat(12);
  const original = filing('original', body, { query: undefined });
  const copy = filing('copy', body, { query: '现场 观测' });
  const article = filing('requested', '研究记录。'.repeat(60), {
    query: '研究记录',
  });
  const agency = filing('syndicated', article.content, {
    query: '研究记录',
    url: 'https://example.gov/mirror',
  });
  const tables = Array.from({ length: 32 }, (_, i) =>
    filing(i, page(i + 1, '营业收入 ' + i + ' 万元'), {
      query: '年度报告 ' + i,
    }),
  );
  const requested = new Set([original.metadata.url, article.metadata.url]);
  const selected = selectEvidence(
    [[...tables, copy, agency, original, article]],
    'quality',
    { requested },
  );
  const urls = selected.map((s) => s.metadata.url);
  assert.equal(selected.length, 32);
  assert.ok([...requested].every((url) => urls.includes(url)));
  assert.ok(!urls.includes(copy.metadata.url));
  assert.ok(!urls.includes(agency.metadata.url));
  assert.equal(original.metadata.query, undefined);
});

test('a supplied URL keeps its exact identity when a search found a tracking variant earlier', () => {
  const preferred = filing('article', '指定链接包含的原始观测记录。', {
    query: undefined,
  });
  const alias = filing('alias', '搜索得到的摘录。', {
    url: preferred.metadata.url + '?utm_source=test',
  });
  const requested = new Set([preferred.metadata.url]);
  const selected = selectEvidence([[alias], [preferred]], 'quality', {
    requested,
  });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].metadata.url, preferred.metadata.url);
  assert.ok(selected[0].content.includes(preferred.content));
  assert.equal(
    selectEvidence([[alias]], 'quality', { requested })[0].metadata.url,
    alias.metadata.url,
  );
});

test('the source cap preserves separate requested documents and uploads before extra transcriptions', () => {
  const contents = (i) => '样本 ' + i + '。' + '监测记录。'.repeat(650);
  const files = ['a', 'b'].map((fileId) =>
    filing(fileId, page(1, contents(fileId)), {
      fileId,
      url: 'file_id://' + fileId,
      query: undefined,
    }),
  );
  for (const [mode, limit, budget] of [
    ['speed', 12, 14000],
    ['balanced', 20, 28000],
    ['quality', 32, 48000],
  ]) {
    const links = Array.from({ length: limit }, (_, i) =>
      filing(
        i,
        page(1, '[视觉识别 待核]\n模拟图表') + '\n\n' + page(2, contents(i)),
        { query: undefined },
      ),
    );
    const requested = new Set(links.map((s) => s.metadata.url));
    const selected = selectEvidence([[...links, ...files]], mode, {
      requested,
    });
    assert.equal(selected.length, limit);
    const urls = new Set(selected.map((s) => s.metadata.url));
    assert.equal(urls.size, limit);
    assert.ok(files.every((s) => urls.has(s.metadata.url)));
    assert.ok(
      links
        .slice(0, limit - files.length)
        .every((s) => urls.has(s.metadata.url)),
    );
    assert.ok(selected.every((s) => !s.content.includes('待核')));
    assert.ok(selected.reduce((sum, s) => sum + s.content.length, 0) <= budget);
  }
});

test('long foreign-language searches exclude text with no shared terms only after two alternatives, retaining translations and selected records', () => {
  const q = 'employee retention pilot working hours';
  const hit = (id, body) =>
    filing(id, '[网页 第 1 段]\n' + body.repeat(9), {
      url: 'https://example.org/' + id,
      title: id,
      query: q,
    });
  const results = [
    hit('study', 'A pilot that reduced working hours. '),
    hit('study2', 'Employee retention in a pilot. '),
  ];
  const miss = hit('product', 'Grade de malha oval com acabamento em metal. ');
  const chinese = hit('report', '译稿显示工作时间变化会影响部分人员的选择。');
  const live = (list, options) =>
    selectEvidence([list], 'quality', options).map((s) => s.metadata.title);
  assert.deepEqual(live([miss, ...results, chinese]), [
    'study',
    'study2',
    'report',
  ]);
  for (const options of [
    { requested: new Set([miss.metadata.url]) },
    { prior: new Map([[miss.metadata.url, ['Grade de malha oval']]]) },
  ])
    assert.ok(live([miss, ...results], options).includes('product'));
  assert.ok(live([miss, results[1]]).includes('product'));
  assert.ok(
    live([
      hit('details', 'The pilot documents an exceptional outcome. '),
      ...results,
    ]).includes('details'),
  );
});

test('repacking an empirical paper preserves its result and a separate study sample before keyword-heavy commentary', () => {
  const peers = Array.from({ length: 10 }, (_, n) =>
    filing('report' + n, page(1, '营业收入 1400 万元。'.repeat(300))),
  );
  const repeat = 'How should an organization measure work? '.repeat(18);
  const record = (id, blocks) =>
    filing(
      id,
      blocks.map((p, i) => '[网页 第 ' + (i + 1) + ' 段]\n' + p).join('\n\n'),
      {
        title: 'An empirical study',
        url: 'https://example.org/' + id,
        query: 'organization measure work',
      },
    );
  const result =
    'Results: after adjustment the association disappeared. ' +
    'A sensitivity check was consistent. '.repeat(5);
  const sample =
    'The study surveyed 141 organizations. The comparison was restricted to matched sites.';
  const paper = record('paper', [
    repeat,
    'Abstract\nBackground and population.',
    result,
    repeat,
  ]);
  const article = record('article', [repeat, sample, repeat]);
  const kept = selectEvidence([[...peers, paper, article]], 'speed');
  assert.ok(
    kept
      .find((s) => s.metadata.url === paper.metadata.url)
      ?.content.includes(result.trim()),
  );
  assert.ok(
    kept
      .find((s) => s.metadata.url === article.metadata.url)
      ?.content.includes(sample),
  );
  assert.ok(kept.reduce((n, s) => n + s.content.length, 0) <= 14000);
});

test('the second budget ranks a recovered passage using its own question and retains one source ID', () => {
  const article = (i) =>
    filing(
      i,
      Array.from(
        { length: 7 },
        (_, n) =>
          '[网页 第 ' +
          (n + 1) +
          ' 段]\nStreet temperature ' +
          i +
          ' ' +
          n +
          '. ' +
          'Public observations. '.repeat(22),
      ).join('\n\n'),
      { title: 'Study', query: 'Street temperature' },
    );
  const originals = Array.from({ length: 32 }, (_, i) => article(i));
  const late = filing(
    0,
    '[网页 第 32 段]\nWind velocity ratio fell by 13 percent.',
    { title: 'Study', query: 'Wind velocity ratio' },
  );
  const selected = selectEvidence([originals, [late]], 'quality');
  assert.equal(selected.length, 32);
  assert.equal(selected[0].metadata.query, 'Street temperature');
  assert.ok(selected[0].content.includes('Street temperature'));
  assert.ok(selected[0].content.includes(late.content));
  assert.doesNotMatch(originals[0].content, /Wind velocity/);
  assert.equal(
    JSON.parse(evidenceContext([originals[0]], 250)).excerptReduced,
    true,
  );
});

test('a single query cannot use all quality filing slots while a new question or reviewed filing is waiting', () => {
  const documents = Array.from({ length: 34 }, (_, i) =>
    filing(i, page(8, '营业收入 ' + (5000 + i) + ' 万元'), {
      query: i === 32 ? '另一家公司的收入数据' : '同一公司年度报告',
    }),
  );
  const prior = new Map([[documents[33].metadata.url, ['营业收入 5033 万元']]]);
  const selected = selectEvidence([documents], 'quality', { prior });
  assert.deepEqual(
    selected.map((s) => s.metadata.url),
    [...documents.slice(0, 30), ...documents.slice(32)].map(
      (s) => s.metadata.url,
    ),
  );
});

test('a verified physical passage takes priority over a generic financial highlight', () => {
  const quote = '本期产成品期末库存与上一期可比。';
  const earlier = page(
    2,
    '经营活动产生的现金流量净额 9500 万元。' + '本期收款。'.repeat(90),
  );
  const verified = page(11, quote + '库存实物量。'.repeat(64));
  const content = earlier + '\n\n' + verified;
  assert.equal(selectExcerpt(content, query, 700), earlier);
  assert.equal(
    selectExcerpt(content, query, 700, (s) => s.includes(quote)),
    verified,
  );
});
