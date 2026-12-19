import assert from 'node:assert/strict';
import test from 'node:test';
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
