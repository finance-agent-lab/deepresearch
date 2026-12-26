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

test('the client validates only explicit mode and enabled sources', () => {
  assert.match(researchSourceError('deepResearch', [], 0), /来源/);
  assert.equal(researchSourceError('deepResearch', [], 1), undefined);
  for (const source of ['web', 'academic', 'discussions'])
    assert.equal(researchSourceError('deepResearch', [source], 0), undefined);
  assert.equal(researchSourceError('speed', [], 0), undefined);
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
