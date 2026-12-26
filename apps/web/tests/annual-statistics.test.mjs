import { test } from 'node:test';
import assert from 'node:assert/strict';
const query = '中国半导体行业现状与趋势';
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    url: 'https://www.stats.gov.cn/sj/zxfbhjd/202602/t20260228_1962662.html',
    title: '中华人民共和国2025年国民经济和社会发展统计公报',
    evidenceType: 'excerpt',
    query,
    ...metadata,
  },
});

test('an access request notice at a government document URL is not evidence', async () => {
  const { unusablePage } =
    await import('../src/lib/agents/search/researcher/actions/search/webQuality.ts');
  const notice =
    'Due to aggressive automated scraping of FederalRegister.gov, programmatic access to these sites is limited to access to our extensive developer APIs.';
  assert.equal(
    unusablePage(
      source(notice, { title: 'Federal Register :: Request Access' }),
    ),
    'template',
  );
  assert.notEqual(
    unusablePage(source('集成电路设备技术标准。', { title: 'Request Access' })),
    'template',
  );
});
