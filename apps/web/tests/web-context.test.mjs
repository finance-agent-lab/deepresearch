import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';

const paragraph = (n, body) => `[网页 第 ${n} 段]\n${body}`;
const article = (content, metadata) => ({
  content,
  metadata: {
    query: '样本企业 产能利用率',
    title: '样本企业半年报',
    url: 'https://example.org/results',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
test('web article, PDF, upload, table and transcription remain verbatim in the prompt', () => {
  const body =
    paragraph(1, 'Summary. '.repeat(500)) +
    '\n' +
    paragraph(40, 'Commodity | Output (GWh)\nSolar | 1,982\n尾注为初步统计。');
  for (const meta of [
    {},
    { unverified: true },
    { fileId: 'x' },
    { method: 'vision' },
    { page: 8 },
  ]) {
    assert.equal(
      JSON.parse(evidenceContext([article(body, meta)])).content,
      body,
    );
  }
});
