import assert from 'node:assert/strict';

const base = process.env.VANE_TEST_URL || 'http://127.0.0.1:3000';
async function request(path, body) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(body?.chatModel ? 180000 : 30000),
  });
  const result = await response.json();
  assert.ok(response.ok, result.message || 'HTTP ' + response.status);
  return result;
}

const { sources } = await request('/api/search/preview', {
  query: '中国新能源汽车销量 2024 2025',
});
assert.ok(sources.length, 'SearXNG returned no results');
assert.equal(new Set(sources.map((s) => s.url)).size, sources.length);
assert.ok(
  sources.every((s) => /^https?:\/\//.test(s.url) && s.domain && s.title),
);
console.log('SearXNG returned %d distinct web pages.', sources.length);

if (process.argv.includes('--with-model')) {
  const { providers } = await request('/api/providers');
  const chat = providers.find((p) => p.chatModels.length);
  assert.ok(chat, 'Please configure a chat model first.');
  const embedding = chat.embeddingModels.length
    ? chat
    : providers.find((p) => p.embeddingModels.length);
  assert.ok(embedding, 'No retrieval method found');
  const result = await request('/api/search', {
    query:
      '联网查询中国汽车工业协会公布的 2023 年和 2024 年中国新能源汽车全年销量，单位为万辆。引用数据来源并用 ECharts 柱状图展示。',
    sources: ['web'],
    optimizationMode: 'speed',
    chatModel: { providerId: chat.id, key: chat.chatModels[0].key },
    embeddingModel: {
      providerId: embedding.id,
      key: embedding.embeddingModels[0].key,
    },
  });
  assert.ok(result.sources?.length, 'No supporting sources in the answer');
  const chart = /```echarts?\s*([\s\S]*?)```/i.exec(result.message);
  assert.ok(
    chart,
    'The answer did not contain a chart. Check model support and source coverage.',
  );
  const { parseChart } =
    await import('../src/components/MessageRenderer/EChart/parse.ts');
  const parsed = parseChart(chart[1], result.sources);
  assert.ok(parsed.data, parsed.error);
  assert.ok(parsed.data.sourceIndices?.length, 'Missing chart citations');
  console.log(
    'Received a validated %s chart with %d cited sources.',
    parsed.data.series[0].type,
    parsed.data.sourceIndices.length,
  );
}
