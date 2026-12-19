import assert from 'node:assert/strict';
import test from 'node:test';
import {
  retryIdentity,
  rememberInterrupted,
  takeInterrupted,
} from '../src/lib/agents/search/reportRetry.ts';

const input = {
  chatId: 'chat',
  messageId: 'message',
  followUp: '行业研究',
  chatHistory: [{ role: 'user', content: '中国' }],
  config: {
    mode: 'quality',
    modelKey: 'provider/model',
    sources: ['web'],
    deepResearch: true,
    systemInstructions: '',
    fileIds: [],
  },
};
const day = new Date('2026-12-19T03:00:00Z');
const key = retryIdentity(input, day);
const session = () => ({ getAllBlocks: () => [] });
const timeout = Object.assign(new Error('timed out'), {
  name: 'APIConnectionTimeoutError',
});
const results = {
  findings: ['unused'],
  report: { sections: ['行业'] },
  searchFindings: [{ content: '原文' }],
};

test('a retry is confined to the same model, day, web scope and conversation', () => {
  assert.ok(key);
  assert.equal(key, retryIdentity(structuredClone(input), day));
  for (const patch of [
    { chatId: 'another' },
    { messageId: 'next' },
    { followUp: '新问题' },
    { chatHistory: [] },
  ])
    assert.notEqual(key, retryIdentity({ ...input, ...patch }, day));
  const configured = (patch) =>
    retryIdentity({ ...input, config: { ...input.config, ...patch } }, day);
  for (const patch of [
    { sources: ['academic'] },
    { mode: 'speed' },
    { systemInstructions: 'new' },
    { modelKey: 'provider/other' },
  ])
    assert.notEqual(key, configured(patch));
  for (const patch of [
    { fileIds: ['attachment'] },
    { sources: [] },
    { modelKey: undefined },
    { deepResearch: false },
  ])
    assert.equal(configured(patch), undefined);
  assert.notEqual(key, retryIdentity(input, new Date('2026-12-20T00:00:00Z')));
});

test('an interrupted session owns one isolated snapshot with the original evidence trace', () => {
  const prior = session();
  const research = structuredClone(results);
  const draft = { groups: ['正文'] };
  rememberInterrupted(prior, key, research, draft, timeout, 'origin');
  research.searchFindings[0].content = '';
  draft.groups.push('错误');
  assert.equal(takeInterrupted(session(), key), undefined);
  const restored = takeInterrupted(prior, key);
  assert.equal(restored.evidenceTraceId, 'origin');
  assert.deepEqual(restored.draft.groups, ['正文']);
  assert.deepEqual(restored.research, { ...results, findings: [] });
  assert.equal(takeInterrupted(prior, key), undefined);
  rememberInterrupted(prior, key, results, draft, timeout);
  assert.equal(takeInterrupted(prior, 'wrong'), undefined);
  assert.equal(takeInterrupted(prior, key), undefined);
});

test('verification failures, cancellation, missing research and published text cannot resume', () => {
  for (const error of [
    new Error('Report verification failed'),
    new DOMException('cancelled', 'AbortError'),
    'APIConnectionError',
    new Error('APIConnectionError'),
  ]) {
    const prior = session();
    rememberInterrupted(prior, key, results, { groups: [] }, error);
    assert.equal(takeInterrupted(prior, key), undefined);
  }
  for (const [prior, research] of [
    [session(), null],
    [session(), { searchFindings: [] }],
    [{ getAllBlocks: () => [{ type: 'text' }] }, results],
  ]) {
    rememberInterrupted(prior, key, research, { groups: [] }, timeout);
    assert.equal(takeInterrupted(prior, key), undefined);
  }
});
