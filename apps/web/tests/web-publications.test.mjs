import assert from 'node:assert/strict';
import test from 'node:test';
import { mixSources } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import { unusablePage } from '../src/lib/agents/search/researcher/actions/search/webQuality.ts';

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

test('a readable filing remains available for a cross-company comparison regardless of the phrasing', () => {
  for (const query of [
    '深交所 001234 2025年 分部信息 现金流量表补充资料',
    '深交所 云海科技 2025年 年度报告',
    '晶圆厂 国产设备 中标 验收 重复采购',
  ])
    assert.equal(
      unusablePage(
        page(
          query,
          '深交所 华洲科技 2025 年财报',
          '深交所收到问询，华洲科技净利润较上年增长。采购成本单独披露。',
        ),
      ),
      undefined,
    );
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
    'navigation',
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
    'navigation',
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
    'navigation',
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
    assert.equal(
      unusablePage(page(query + ' 留言', title, body)),
      'unanswered',
    );
  }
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
