import test from 'node:test';
import assert from 'node:assert/strict';
import {
  researchRequest,
  researchSourceError,
  restoredMode,
} from '../src/lib/hooks/researchMode.ts';
import { readChatStream } from '../src/lib/hooks/chatStream.ts';

test('a restored Deep Research turn explicitly requests quality while the existing three modes stay separate', () => {
  for (const mode of ['speed', 'balanced', 'quality']) {
    assert.deepEqual(researchRequest(restoredMode(mode)), {
      optimizationMode: mode,
      deepResearch: false,
    });
  }
  assert.deepEqual(researchRequest(restoredMode('deepResearch')), {
    optimizationMode: 'quality',
    deepResearch: true,
  });
  for (const old of [null, undefined, 'unknown'])
    assert.equal(restoredMode(old), 'speed');
});

test('deep research and automatically recognized reports require permitted sources without widening scope', () => {
  const check = (query, sources = [], files = 0) =>
    researchSourceError('deepResearch', query, sources, files);
  assert.match(check('电力投资'), /来源/);
  assert.equal(check('电力投资', [], 1), undefined);
  for (const source of ['web', 'academic', 'discussions'])
    assert.equal(check('电力投资', [source]), undefined);
  assert.match(check('不要联网，分析投资', ['web']), /附件/);
  assert.equal(check('只使用附件', ['web'], 1), undefined);
  assert.match(
    check('只参考链接 https://example.org/', ['academic'], 1),
    /网页/,
  );
  assert.match(check('只使用给定链接', ['web'], 1), /提供/);
  assert.equal(check('只参考链接 https://example.org/', ['web']), undefined);
  assert.match(
    researchSourceError('speed', '写一份光伏行业研报', [], 0),
    /来源/,
  );
  assert.equal(
    researchSourceError('quality', '把以下句子翻译成英文', [], 0),
    undefined,
  );
});

test('failed HTTP requests display the sanitized server message without accepting a partial answer', async () => {
  const response = Response.json(
    { message: '请检查 OpenAI 连接。' },
    { status: 400 },
  );
  await assert.rejects(
    readChatStream(
      response,
      [{ type: 'text', data: 'draft' }],
      () => {},
      () => {},
    ),
    /请检查 OpenAI 连接/,
  );
});

test('new messages and API requests including legacy speed budgets always investigate unless the API explicitly opts out', async () => {
  const { defaultResearchMode, resolveResearchMode } =
    await import('../src/lib/hooks/researchMode.ts');
  assert.equal(defaultResearchMode, 'deepResearch');
  for (const optimizationMode of [undefined, 'speed', 'balanced', 'quality']) {
    for (const deepResearch of [true, undefined]) {
      assert.deepEqual(
        resolveResearchMode({ deepResearch, optimizationMode }),
        { deepResearch: true, mode: 'quality' },
      );
    }
    assert.deepEqual(
      resolveResearchMode({ deepResearch: false, optimizationMode }),
      { deepResearch: false, mode: optimizationMode ?? 'speed' },
    );
  }
});
