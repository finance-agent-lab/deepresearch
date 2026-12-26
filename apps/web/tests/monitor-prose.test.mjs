import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  writeFile,
  readdir,
  readFile,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from '../../../scripts/monitor-prose.mjs';

const script = fileURLToPath(
  new URL('../../../scripts/monitor-prose.mjs', import.meta.url),
);
const secret = 'PRIVATE-REPORT-FRAGMENT';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'vane-monitor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function run(id, details) {
    const dir = join(root, id);
    await mkdir(dir);
    if (details)
      await writeFile(
        join(dir, 'run.json'),
        JSON.stringify({ id, ...details }),
      );
    return dir;
  }
  return { root, run };
}
function check(...args) {
  const out = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
  });
  assert.equal(out.status, 1, out.stderr);
  assert.doesNotMatch(out.stdout + out.stderr, new RegExp(secret));
  return args.includes('--json') ? JSON.parse(out.stdout) : out.stdout;
}

test('monitor recomputes the archive, ignores cached reviews and never leaks or updates its sources', async (t) => {
  const { root, run } = await fixture(t);
  const dir = await run('old', {
    status: 'completed',
    startedAt: '2025-04-03T00:00:00Z',
  });
  const files = {
    'prompt.md': secret,
    'answer.md': secret,
    'report.md': secret,
    'sources.json': JSON.stringify([
      { content: secret, metadata: { title: secret } },
    ]),
    'events.jsonl': JSON.stringify({
      name: 'report.editor',
      data: { blockers: [secret] },
    }),
    'review.json': JSON.stringify({
      issues: [],
      prose: { status: 'verified', chapters: 1, analyzed: 1, gaps: 0 },
    }),
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(join(dir, name), content);
  await run('unfinished', {
    status: 'running',
    startedAt: '2025-04-02T08:00:00+08:00',
  });
  await run('error', { status: 'failed', error: secret });
  await run('upload', { route: 'upload', status: 'completed' });
  await run('missing');
  const broken = await run('corrupt');
  await writeFile(join(broken, 'run.json'), secret);
  const snapshot = await readdir(dir);
  const result = check('--json', dir, root, broken);
  assert.equal(result.ok, false);
  assert.equal(result.totals.runs, 5);
  assert.equal(result.totals.incomplete, 2);
  assert.equal(result.totals.verified, 0);
  assert.equal(result.runs[0].id, 'unfinished');
  assert.equal(result.runs[1].id, 'old');
  assert.ok(result.runs[1].reviewIssues > 0);
  assert.ok(result.totals.unavailable >= 2);
  assert.deepEqual(await readdir(dir), snapshot);
  for (const [name, content] of Object.entries(files))
    assert.equal(await readFile(join(dir, name), 'utf8'), content);
  assert.match(check(dir), /正文复核.*\n.*old.*验收问题/s);
});

test('no archive, upload-only and linked metadata never count as verified runs', async (t) => {
  const { root, run } = await fixture(t);
  assert.equal(check(root, '--json').ok, false);
  const upload = await run('upload', { route: 'upload', status: 'completed' });
  assert.equal(check(root, '--json').totals.runs, 0);
  const linked = await run('linked');
  await symlink(join(upload, 'run.json'), join(linked, 'run.json'));
  assert.equal(check(root, '--json').totals.unavailable, 1);
});

test('compare measured runs by date, excluding missing and older protocols from changes', () => {
  const first = {
    id: 'a',
    status: 'verified',
    chapters: 3,
    analyzed: 2,
    gaps: 1,
    proseIssues: 0,
    warnings: 1,
    startedAt: '2026-01-01',
  };
  const last = {
    ...first,
    id: 'b',
    status: 'failed',
    analyzed: 1,
    proseIssues: 1,
    startedAt: '2026-01-03',
  };
  assert.equal(summarize([first]).ok, true);
  assert.equal(summarize([]).ok, false);
  const result = summarize([
    last,
    { id: 'old', status: 'unavailable', startedAt: '2026-01-02' },
    first,
    { id: 'unknown', status: 'unavailable' },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.totals.chapters, 6);
  assert.equal(result.totals.analyzed, 3);
  assert.equal(result.totals.unavailable, 2);
  assert.deepEqual(result.runs[2].change, {
    from: 'a',
    analyzed: -1,
    gaps: 0,
    proseIssues: 1,
  });
  assert.equal(result.runs[3].change, undefined);
});
