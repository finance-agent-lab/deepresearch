import assert from 'node:assert/strict';
import test from 'node:test';
import { selectEvidence } from '../src/lib/agents/search/evidence.ts';
import {
  mixSources,
  selectExcerpt,
} from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import {
  unusablePage,
  webTableExtract,
} from '../src/lib/agents/search/researcher/actions/search/webQuality.ts';

const page = (query, title, text, metadata = {}) => ({
  metadata: {
    query,
    title,
    url: 'https://example.gov.cn/publications',
    evidenceType: 'excerpt',
    ...metadata,
  },
  content: '[网页 第 1 段]\n' + text,
});

test('a single stock code cannot be satisfied by unrelated exchange questions or a matching amount', () => {
  const query = '深交所 001234 2025年 分部信息 现金流量表补充资料';
  const other = '远洋制药收到深交所年报问询函';
  const text = '深交所要求远洋制药说明分部信息和经营现金流量表差异。';
  for (const record of [
    page(query, other, text),
    page(query, other, text + '证券代码：300789。'),
    page('001234.SZ 2025年度报告', other, text),
    page(
      'SH600123 2025年 年度报告',
      other,
      text + '\n现金流量表 | 600123 | 77',
    ),
    page(query, other, text + '\n金额为1001234元。'),
  ])
    assert.equal(unusablePage(record), 'off_topic');
  for (const record of [
    page(query, '甲公司（001234）', '现金流量表补充资料。'),
    page(query, '甲公司年报', '证券代码：001234\n董事会报告。'),
    page(query, '甲公司年报', '证券代码：001234\n现金流量表补充资料。'),
    page(query, '现金流量表', '甲公司（001234.SZ）披露经营现金流。'),
    page(query, '现金流量表', '披露经营现金流。', {
      url: 'https://issuer.example/view?stockid=001234',
    }),
    page('深交所 001234 300789 现金流量表', other, text),
    page(query + ' 同行对比', other, text),
    page('深交所 600123万元 现金流量表', other, text),
    page('海关编码 854231 现金流量表', other, text),
    page('', other, text),
    page(query, other, text, { fileId: 'upload' }),
    page(query, other, text, { evidenceRole: 'conflict' }),
  ])
    assert.equal(unusablePage(record), undefined);
});

test('a named issuer can use its abbreviated name, while comparisons keep the other issuer', () => {
  const query = '深交所 云海科技 2025年 年度报告';
  const other = '华洲科技集团股份有限公司2025年年度报告';
  const text = '深交所披露年报，华洲科技净利润较上年增长。';
  for (const request of [
    query,
    '云海科技集团股份有限公司 2025年 年度报告',
    '2025年 云海科技 年报',
  ])
    assert.equal(unusablePage(page(request, other, text)), 'off_topic');
  for (const record of [
    page(query, '深交所公司公告', '云海科技公布年度报告。'),
    page('江苏云海科技股份有限公司 年度报告', '云海科技2025年年度报告', text),
    page('云海控股股份有限公司 2025年 年度报告', '云海集团年报', text),
    page('云海科技 华洲科技 2025年 年度报告', other, text),
    page('云海科技与华洲科技 2025年 年度报告', other, text),
    page('云海科技 2025 年度报告 同业比较', other, text),
    page('深交所 上市公司 2025 年度报告', other, text),
    page(query, 'Annual report', 'The consolidated result is in the report.'),
  ])
    assert.equal(unusablePage(record), undefined);
});

test('a link and platform disclaimer do not establish the contents of a filing', () => {
  const title = '样本集团：2025年年度报告 网页链接';
  const disclaimer =
    '风险提示：用户发表的所有文章仅代表个人观点，与论坛的立场无关。投资决策需建立在独立思考之上。';
  const stub = [
    '样本集团(SZ001234)',
    '发布于2026-03-30 19:56来自公告',
    title,
    disclaimer,
  ].join('\n');
  const query = '样本集团 年度报告';
  for (const text of [stub, disclaimer, '网页链接\n' + disclaimer]) {
    assert.equal(unusablePage(page(query, title, text)), 'navigation');
    assert.equal(unusablePage(page('', title, text)), 'navigation');
  }
  for (const extra of [
    '公司披露收入增长。',
    '权益 | 73',
    '样本集团：2025年收入增长7% 网页链接',
  ])
    assert.equal(
      unusablePage(page(query, title, extra + '\n' + stub)),
      undefined,
    );
  assert.equal(
    unusablePage(page(query + ' 平台风险提示', title, stub)),
    undefined,
  );
  assert.equal(
    unusablePage(page(query, title, stub, { fileId: 'x' })),
    undefined,
  );
});

test('a dated industry release keeps its rank and requested years precede same-title copies without banning fallback hosts', () => {
  const query = '2024—2025年 航运行业 业务量 业务收入';
  const source = (site, year, suffix = '') =>
    page(query, year + '年航运行业统计公报' + suffix, site, {
      url: 'https://' + site + '/' + year,
    });
  const first = source('agency.gov.cn', 2024);
  const mirror = source('region.gov.cn', 2024, ' - 地方门户');
  const latest = source('agency.gov.cn', 2025);
  const running = page(query, '管理局公布2024年航运行业运行情况', '运行情况', {
    url: 'https://agency.gov.cn/run',
  });
  const repost = page(query, running.metadata.title + '-新闻', '转载', {
    url: 'https://news.example/run',
  });
  const groups = [
    [first, mirror, latest],
    [running, repost],
  ];
  assert.deepEqual(mixSources(groups, 5, new Set(), true), [
    first,
    running,
    latest,
    repost,
    mirror,
  ]);
  assert.deepEqual(mixSources(groups, 2), [first, repost]);
  const unrelated = page(query, '说明', '其他', {
    url: 'https://example.net/help',
  });
  assert.deepEqual(
    mixSources([[first, mirror, unrelated]], 2, new Set(), true),
    [first, mirror],
  );
  const known = new Set([first.metadata.url]);
  const single = (query) =>
    [latest, mirror].map((s) => ({ ...s, metadata: { ...s.metadata, query } }));
  const annual = single('全国 2025年 航运 业务收入 累计');
  assert.equal(mixSources([annual], 1, known, true)[0], annual[0]);
  for (const request of [
    '2025年11月 航运 业务收入',
    '2024年 航运 业务收入',
    '航运 市场对照',
  ]) {
    const candidates = single(request);
    assert.equal(mixSources([candidates], 1, known, true)[0], candidates[1]);
  }
});

test('the monthly table keeps its own caption, two header rows and physical row position', () => {
  const title = '全国运输行业发展情况表';
  const first = '指标名称 | 单位 | 12月份 | 比去年同期增长（%）';
  const labels = '累计 | 当月 | 累计 | 当月';
  const row = '1、货运业务 | 亿元 | 501.2 | 43.8 | 5.4 | -0.2';
  const query = '货运业务 业务收入';
  const lines = ['2023年样本口径变更。', title, first, labels, row];
  const block = [
    '[网页 第 2 段]',
    title,
    first,
    labels,
    '同表 [网页 第 5 段]',
    row,
  ].join('\n');
  assert.equal(webTableExtract([...lines], query, 500), block);
  const document = [...lines, '注释。'.repeat(210)].join('\n');
  assert.ok(selectExcerpt(document, query, 600).startsWith(block));
  const reversed = '当月 | 累计 | 当月 | 累计';
  const extra = [first.replace('12月份', '9月份'), reversed, row];
  const separate = webTableExtract([...lines, ...extra], query, 500);
  assert.equal(
    separate.split('\n\n')[1],
    ['[网页 第 6 段]', extra[0], reversed, '同表 [网页 第 8 段]', row].join(
      '\n',
    ),
  );
  for (const broken of [
    [first, row],
    [first, '累计 | 当月 | 当月 | 累计', row],
    [first, labels, row.replace('43.8 | ', '')],
    [first, labels, row.replace('43.8', '')],
  ])
    assert.equal(webTableExtract(broken, query, 500), '');
});

test('copyright, byline and investing notices do not supply a missing article', () => {
  const query = '样本企业 第三季度报告';
  const title = '样本企业第三季度业绩公告';
  const byline = [
    '来源：样本日报',
    '作者：甲',
    '|',
    '2026-10-22 22:02',
    '字号',
    '凡本报注明“来源：样本日报”的作品，著作权属于本报。未经本报书面授权不得转载，本报保留追责的权利。',
  ].join('\n');
  const portal = [
    '数据来源：样本数据库',
    '郑重声明：发布此信息的目的在于传播更多信息，与本站立场无关。该信息不对您构成任何投资建议，据此操作，风险自担。',
    '基金开户',
    '产品介绍',
    '扫一扫下载APP',
    'ICP备123456号  版权所有：数据平台',
    '[网页 第 38 段]',
    '关于我们',
    '联系我们',
  ].join('\n');
  for (const shell of [byline, portal]) {
    assert.equal(unusablePage(page(query, title, shell)), 'navigation');
    for (const finding of ['收入 | 7', '收入 7', '暂缓扩产。', '暂缓扩产']) {
      for (const text of [finding + '\n' + shell, shell + '\n' + finding])
        assert.equal(unusablePage(page(query, title, text)), undefined);
    }
    const explicit = page('', title, shell);
    const requested = new Set([explicit.metadata.url]);
    assert.equal(unusablePage(explicit), 'navigation');
    assert.deepEqual(
      selectEvidence([[explicit]], 'quality', { requested }),
      [],
    );
    const short = page('', title, '公司暂停扩产\n' + shell);
    assert.equal(selectEvidence([[short]], 'quality', { requested }).length, 1);
    assert.equal(
      unusablePage(page(query, title, shell, { fileId: 'a' })),
      undefined,
    );
  }
  assert.equal(unusablePage(page(query + ' 著作权', title, byline)), undefined);
  assert.equal(
    unusablePage(page(query + ' 平台声明', title, portal)),
    undefined,
  );
  assert.equal(
    unusablePage(
      page(
        query,
        title,
        portal.replace('该信息', '第三季度收入增长15%。该信息'),
      ),
    ),
    undefined,
  );
  assert.equal(
    unusablePage(
      page(
        query,
        title,
        portal.replace('风险自担。', '风险自担。公司暂停扩产。'),
      ),
    ),
    undefined,
  );
});

const urls = (records) => records.map((item) => item.metadata.url);

test('a wire story and a wrapped repost count once, preserving dates, analysis and corrections', () => {
  const query = '动力电池 产量';
  const title = '协会公布上半年动力电池生产情况及区域调查结果';
  const body =
    '电池协会秘书长6月26日在行业峰会上表示，今年上半年动力电池产量预计同比增长15%。按本次调查口径，仅统计本地区已投产的动力电池生产线，不含在建项目。';
  const dispatch = page(query, title, title + '\n示例社6月26日电，' + body, {
    url: 'https://agency.example/news',
    publishedDate: '2026-06-26',
  });
  const post = page(
    query,
    '【' + title + '】电池协会秘书长… - 论坛',
    [
      '7X24快讯',
      '发布于2026-06-26 11:10来自论坛 · 四川',
      '关注',
      '【' + title + '】' + body,
      '风险提示：用户发表的所有文章仅代表个人观点，与论坛的立场无关。投资决策需建立在独立思考之上。',
    ].join('\n'),
    { url: 'https://forum.example/1' },
  );
  for (const batches of [
    [[post], [dispatch]],
    [[dispatch], [post]],
  ]) {
    const selected = selectEvidence(batches, 'quality');
    assert.deepEqual(urls(selected), urls([dispatch]));
    assert.equal(selected[0].content, dispatch.content);
  }
  assert.deepEqual(
    urls(
      selectEvidence([[dispatch, post]], 'quality', {
        requested: new Set(urls([post])),
      }),
    ),
    urls([post]),
  );
  const reissued = {
    ...post,
    metadata: { ...post.metadata, publishedDate: '2026-06-27' },
  };
  assert.deepEqual(
    urls(selectEvidence([[dispatch, reissued]], 'quality')),
    urls([dispatch, reissued]),
  );
  for (const content of [
    post.content.replace('15%', '16%'),
    post.content.replace('6月26日', '6月25日'),
    post.content.replace(title, title + '已经撤回'),
    post.content + '\n补充：调查结果尚未定稿。',
    post.content.replace(
      /风险提示：.*/,
      '风险提示：若部分产线延后投产，上述预测可能落空。',
    ),
  ])
    assert.deepEqual(
      urls(selectEvidence([[dispatch, { ...post, content }]], 'quality')),
      urls([dispatch, post]),
    );
});

test('a matching embed preview yields to its article without moving the preview wording to the original', () => {
  const query = '动力电池 产量';
  const title = '协会公布上半年动力电池生产情况及区域调查结果';
  const lead = '电池协会在新闻发布会上公布，';
  const url = 'https://news.example/42';
  const article = page(
    query,
    title + ' | 样本网',
    lead +
      '今年上半年动力电池产量同比增长15%。按本次调查口径，仅统计本地区已投产的动力电池生产线，不含在建项目。与上季度相比，样本数量未变化。',
    { url, publishedDate: '2026-06-26' },
  );
  const preview = page(
    query,
    title + ' – 样本网-123IT',
    title + '\n' + lead + '电池产量增长15%，样本规模不变。\n样本网-123IT',
    { url: url + '/embed', publishedDate: '2026-06-26' },
  );
  const selected = selectEvidence([[preview], [article]], 'quality');
  assert.deepEqual(urls(selected), [url]);
  assert.equal(selected[0].content, article.content);
  assert.deepEqual(
    urls(selectEvidence([[preview]], 'quality')),
    urls([preview]),
  );
  assert.deepEqual(
    urls(
      selectEvidence([[article, preview]], 'quality', {
        requested: new Set(urls([preview])),
      }),
    ),
    urls([article, preview]),
  );
  for (const candidate of [
    { ...preview, content: preview.content.replace('15%', '16%') },
    { ...preview, content: preview.content.replace('增长15%', '下降15%') },
    {
      ...preview,
      content: preview.content.replace('电池产量增长', '更正：电池产量增长'),
    },
    {
      ...preview,
      metadata: { ...preview.metadata, publishedDate: '2026-06-27' },
    },
    { ...preview, metadata: { ...preview.metadata, url: url + '0/embed' } },
    { ...preview, metadata: { ...preview.metadata, evidenceRole: 'conflict' } },
  ])
    assert.deepEqual(
      urls(selectEvidence([[candidate, article]], 'quality')),
      urls([candidate, article]),
    );
});

test('a yearbook frame or attachment-only release cannot stand in for its missing data', () => {
  const fallback =
    '<body topmargin="2">\n<p>此网页使用了框架，但您的浏览器不支持框架。</p>\n</body>';
  const yearbook = (body) => page('统计年鉴 产量', '中国统计年鉴—2021', body);
  assert.equal(unusablePage(yearbook(fallback)), 'template');
  assert.equal(unusablePage(yearbook(fallback + '\n产量 | 540')), undefined);
  const title = '2026年11月规模以上工业主要产品产量';
  const shell = [
    '首页',
    '统计数据',
    '字号',
    '大',
    '中',
    '小',
    '2026-12-17',
    '下载附件',
    title + '.xlsx',
  ].join('\n');
  const query = '国家统计局 主要工业产品产量';
  assert.equal(unusablePage(page(query, title, shell)), 'navigation');
  for (const excerpt of ['集成电路 | 531 | 15.3', '产量同比增长。']) {
    assert.equal(
      unusablePage(page(query, title, shell + '\n' + excerpt)),
      undefined,
    );
  }
  assert.equal(
    unusablePage(page(query + ' 附件下载', title + ' 附件下载', shell)),
    undefined,
  );
  assert.equal(unusablePage(page('', title, shell)), undefined);
});

test('dated report titles yield to filings, financial tables and explicit calendar requests', () => {
  const title = '样本公司三季度报告';
  const query = '样本公司 2026年 第三季度报告';
  const rows = [2026, 2025, 2024].map(
    (year) => year + '-10-31 样本公司：' + year + '年第三季度报告',
  );
  const archive =
    '快速通道: | ' + rows.join('') + '\nCopyright © 2026\n风险自担。';
  assert.equal(unusablePage(page(query, title, archive)), 'navigation');
  assert.equal(unusablePage(page(query, title, rows.join('\n'))), 'navigation');
  for (const content of [
    '营业收入 | 123\n' + archive,
    '营业收入 123\n' + archive,
    '公司披露原料采购出现波动。\n' + archive,
    rows[0].repeat(3),
  ])
    assert.equal(unusablePage(page(query, title, content)), undefined);
  assert.equal(
    unusablePage(page(query + ' 披露日期', title, archive)),
    undefined,
  );
  const years = ['统计年鉴—2025', '统计年鉴—2024', '统计年鉴—2023'].join('\n');
  assert.equal(unusablePage(page('统计年鉴', '统计年鉴', years)), 'navigation');
});

test('a list of repeated dated questions carries no agency response', () => {
  const title = '工业产品产量';
  const query = '统计年鉴 集成电路 产量';
  const questions = [
    '产量口径是否可比？',
    '2025-08-12',
    '集成电路如何计量？',
    '集成电路如何计量？',
    '2024-08-11',
  ].join('\n');
  for (const body of [
    questions,
    '历史留言\n统计年鉴\n' + questions + '\n留言查询',
  ]) {
    assert.equal(unusablePage(page(query, title, body)), 'unanswered');
    assert.equal(
      unusablePage(page(query, title, body + '\n答复：按块计量。')),
      undefined,
    );
    assert.equal(unusablePage(page(query + ' 留言', title, body)), undefined);
  }
});

test('a shared procurement process alone cannot establish a match to a specific product', () => {
  const query = '晶圆厂 国产设备 中标 验收 重复采购';
  const title = '对政府采购活动中将国产产品作为进口产品验收履约的处理处罚';
  const body = '某单位进口检验仪器采购项目中标产品为气相色谱仪。';
  assert.equal(unusablePage(page(query, title, body)), 'off_topic');
  for (const record of [
    page(query, title, '晶圆厂另有中标项目。'),
    page(query, '晶圆制造设备采购中标结果', '设备月底交付。'),
    page('政府采购 国产设备 验收 认定标准', title, body),
    page('采购 中标 验收', title, body),
    page(query, 'Equipment procurement', 'The supplier announced an award.'),
    page('', title, body),
    page(query, title, body, { unverified: true }),
    page(query, title, body, { fileId: 'a', url: 'file_id://a' }),
  ])
    assert.equal(unusablePage(record), undefined);
});

test('generic product categories do not match a named statistical release to unrelated help posts', () => {
  const query = 'WSTS 2025 revised annual billings product categories';
  const title = 'Server 2025 product category missing';
  const help = 'The product categories list is refreshed automatically.';
  assert.equal(unusablePage(page(query, title, help)), 'off_topic');
  assert.equal(
    unusablePage(
      page(query, 'WSTS release', 'The product categories have changed.'),
    ),
    undefined,
  );
  assert.equal(
    unusablePage(page(query, '市场统计', '按不同产品分类的全球销售额。')),
    undefined,
  );
});
