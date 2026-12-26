import { fixtureBrief, finalReview } from './research-fixtures.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectResearch } from '../../../scripts/inspect-research.mjs';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

const script = fileURLToPath(
  new URL('../../../scripts/inspect-report.mjs', import.meta.url),
);
const prompt = '检查实验对照组';

const answer = '## 对照结果\n对照组同期也发生变化[1]。';
const source = {
  content: '对照组同期也发生变化。',
  metadata: {
    title: '样本记录',
    url: 'https://example.org/group',
    evidenceType: 'excerpt',
  },
};
const report = fixtureBrief([source], { sections: ['对照结果'] }, {});
const request = {
  message: { chatId: 'chat', messageId: 'turn', content: prompt },
  deepResearch: true,
  optimizationMode: 'quality',
  history: [['user', 'private-history']],
  files: [],
  sources: ['web'],
  chatModel: { providerId: 'openai', key: 'model' },
  systemInstructions: '',
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'vane-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID();
  const next = randomUUID();
  const evidenceSessionId = randomUUID();
  const checkpoint = { evidenceSessionId, evidenceTraceId: id, groups: 1 };
  const original = join(root, id);
  const dir = join(root, next);
  await mkdir(original);
  await mkdir(dir);
  const failure = { characters: 0, sources: 1, error: { data: 'interrupted' } };
  const success = { characters: answer.length, sources: 1 };
  const search = { name: 'web_search', round: 1 };
  const prior = {
    run: {
      id,
      route: 'chat',
      startedAt: '2026-03-01T00:00:00Z',
      status: 'failed',
      ...failure,
    },
    request,
    prompt,
    sources: [source],
    events: {
      'run.start': { route: 'chat', sessionId: evidenceSessionId },
      'report.plan': { plan: report },
      'report.search.start': {
        ...search,
        args: { queries: ['private-query'] },
      },
      'report.search.end': { ...search, results: [source.metadata] },
      'report.evidence': { selected: [{ ...source, index: 1 }] },
      'report.research.end': { report, sourceCount: 1, stop: 'covered' },
      'report.group.end': { group: 1, unresolved: [] },
      'report.interrupted': checkpoint,
      'run.failed': failure,
    },
  };
  const current = {
    run: {
      id: next,
      route: 'chat',
      startedAt: '2026-03-01T01:00:00Z',
      status: 'completed',
      ...success,
    },
    request,
    prompt,
    sources: [source],
    events: {
      'run.start': { route: 'chat', sessionId: randomUUID() },
      'report.resume': {
        ...checkpoint,
        previousSession: evidenceSessionId,
        sources: 1,
        report,
      },
      'report.writer.start': { brief: report, sourceCount: 1 },
      'report.groups': { groups: [report.sections] },
      'report.group.resume': { group: 1 },
      'report.group.end': { group: 1, unresolved: [] },
      'report.computations': { analysis: report.analysis },
      'report.final_review': finalReview(answer, [source]),
      'report.writer.end': {
        comparisonCount: 0,
        groupCount: 1,
        unresolved: [],
      },
      'run.completed': success,
    },
  };
  async function save(path, data) {
    const rows = Object.entries(data.events).map(([name, data], i) =>
      JSON.stringify({ seq: i + 1, name, data }),
    );
    for (const [name, body] of Object.entries({
      'prompt.md': data.prompt,
      'run.json': JSON.stringify({
        events: rows.length,
        writeErrors: 0,
        ...data.run,
      }),
      'request.json': JSON.stringify(data.request),
      'sources.json': JSON.stringify(data.sources),
      'events.jsonl': rows.join('\n'),
    }))
      await writeFile(join(path, name), body);
  }
  await writeFile(join(dir, 'answer.md'), answer);
  await writeFile(join(dir, 'report.md'), reportMarkdown(answer, [source]));
  const inspect = () => inspectResearch(dir, prompt, answer, [source]);
  async function check(change = () => {}) {
    const from = structuredClone(prior);
    const to = structuredClone(current);
    change(from, to);
    await save(original, from);
    await save(dir, to);
    return inspect();
  }
  return { check, inspect, dir, original, id };
}

test('recovery traces reuse only the failed run’s verified searches, even after multiple disconnects', async (t) => {
  const { check, dir, id } = await fixture(t);
  const result = await check();
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.resume, { evidenceTraceId: id, groups: 1 });
  assert.deepEqual(result.searches, [
    { round: 1, tool: 'web_search', results: 1 },
  ]);
  const out = spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const md = await readFile(join(dir, 'review.md'), 'utf8');
  const review = await readFile(join(dir, 'review.json'), 'utf8');
  assert.match(md, new RegExp('断线恢复.*' + id));
  assert.equal(JSON.parse(review).trace.resume.evidenceTraceId, id);
  assert.doesNotMatch(
    md + review + out.stdout,
    /private-history|private-query/,
  );
  const later = await check((from, to) => {
    to.events['report.resume'].previousSession = randomUUID();
    from.events['report.interrupted'].groups = 0;
    delete from.events['report.group.end'];
  });
  assert.deepEqual(later.issues, []);
  const freshDraft = await check((from, to) => {
    from.events['report.interrupted'].groups = 0;
    to.events['report.resume'].groups = 0;
    delete from.events['report.group.end'];
    delete to.events['report.group.resume'];
  });
  assert.deepEqual(freshDraft.issues, []);
  assert.equal(freshDraft.resume.groups, 0);
  const unpublished = await check((from, to) => {
    delete to.events['report.final_review'];
  });
  assert.match(unpublished.issues.join(' '), /终审/);
});

function rejected(result) {
  assert.match(result.issues.join(' '), /无法核实断线恢复/);
  assert.equal(result.resume, undefined);
  assert.deepEqual(result.searches, []);
}

test('recovery fails closed on altered identity, sources, failed status or retrieval records', async (t) => {
  const { check } = await fixture(t);
  for (const change of [
    (f) => (f.run.status = 'completed'),
    (f) => (f.run.id = randomUUID()),
    (f) => (f.run.writeErrors = 1),
    (f) => (f.prompt += ' changed'),
    (f) => (f.request.message.chatId = 'other-chat'),
    (f) => (f.request.message.messageId = 'other-turn'),
    (f) => (f.request.chatModel.key = 'other-model'),
    (f) => (f.request.chatModel.providerId = 'other-provider'),
    (f) => (f.request.history = []),
    (f) => (f.request.systemInstructions = 'changed'),
    (f) => (f.sources[0].content += ' changed'),
    (f) => delete f.events['run.failed'],
    (f) => delete f.events['report.interrupted'],
    (f) => delete f.events['report.group.end'],
    (f) => (f.events['report.interrupted'].evidenceSessionId = randomUUID()),
    (f) => (f.events['report.research.end'].reusedFrom = randomUUID()),
    (f) => delete f.events['report.research.end'],
    (f) => delete f.events['report.search.start'],
    (f) => (f.events['report.search.end'].results = []),
    (f) => {
      f.events['report.search.start'].name = 'invented';
      f.events['report.search.end'].name = 'invented';
    },
    (f) => (f.events['report.evidence'].selected[0].content = 'fabricated'),
    (f) => (f.events['report.plan'].plan.sections = ['other']),
    (f, c) => (c.events['report.resume'].evidenceSessionId = randomUUID()),
    (f, c) => (c.events['report.resume'].evidenceTraceId = '../' + f.run.id),
    (f, c) => (c.events['report.resume'].evidenceTraceId = c.run.id),
    (f, c) => (c.events['report.resume'].report.sections = ['changed']),
    (f, c) => (c.events['report.group.resume'].group = 2),
    (f, c) => delete c.events['run.completed'],
    (f, c) => {
      f.events = {
        'run.start': f.events['run.start'],
        'report.resume': c.events['report.resume'],
        ...f.events,
      };
    },
  ])
    rejected(await check(change));
});

test('even valid linked files and directories cannot substitute for the original trace', async (t) => {
  const { check, inspect, original } = await fixture(t);
  assert.deepEqual((await check()).issues, []);
  const path = join(original, 'request.json');
  await rename(path, path + '.real');
  await symlink(path + '.real', path);
  rejected(await inspect());
  await rm(path);
  await rename(path + '.real', path);
  await rename(original, original + '.real');
  await symlink(original + '.real', original, 'dir');
  rejected(await inspect());
});
