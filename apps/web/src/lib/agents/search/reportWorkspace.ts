import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { redactText } from '../../trace.ts';
import type { Chunk } from '../../types';
import { reportMarkdown } from '../../utils/reportMarkdown.ts';

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Report verification failed');
}

// Only server-generated names enter this store. No API accepts a workspace
// path or reopens an arbitrary report by an ID supplied by a client.
function privateFiles(id: string) {
  const root = process.env.DATA_DIR || process.cwd();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const data = join(realpathSync(root), 'data');
  const reports = join(data, 'reports');
  const dir = join(reports, id);
  const privateMode = (mode: number) =>
    process.platform === 'win32' || !(mode & 0o077);
  for (const path of [data, reports, dir]) {
    mkdirSync(path, { recursive: path !== dir, mode: 0o700 });
    const stat = lstatSync(path);
    check(stat.isDirectory() && (path === data || privateMode(stat.mode)));
  }
  const original = lstatSync(dir);
  function verifyDirectory() {
    const stat = lstatSync(dir);
    check(
      stat.isDirectory() &&
        stat.dev === original.dev &&
        stat.ino === original.ino &&
        privateMode(stat.mode) &&
        realpathSync(dir) === dir,
    );
  }

  // Validate against the writer's own receipts, never a digest read from
  // disk alongside potentially altered Markdown.
  const receipts = new Map<string, { sha256: string; bytes: number }>();
  const hash = (value: string) =>
    createHash('sha256').update(value).digest('hex');
  function read(name: string) {
    const receipt = receipts.get(name);
    check(receipt);
    verifyDirectory();
    const fd = openSync(
      join(dir, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      check(
        stat.isFile() &&
          stat.nlink === 1 &&
          privateMode(stat.mode) &&
          stat.size === receipt.bytes,
      );
      const content = readFileSync(fd, 'utf8');
      check(hash(content) === receipt.sha256);
      return content;
    } finally {
      closeSync(fd);
    }
  }
  function write(name: string, value: string) {
    if (receipts.has(name)) read(name);
    verifyDirectory();
    const tmp = join(dir, '.' + randomUUID() + '.tmp');
    const content = redactText(value);
    try {
      writeFileSync(tmp, content, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, join(dir, name));
    } finally {
      rmSync(tmp, { force: true });
    }
    receipts.set(name, {
      sha256: hash(content),
      bytes: Buffer.byteLength(content),
    });
  }
  // Never accept cleanup paths from model output or from a manifest on disk.
  function discardWorkingCopies() {
    for (const name of receipts.keys()) {
      if (name === 'report.md' || name === 'manifest.json') continue;
      read(name);
      rmSync(join(dir, name));
      receipts.delete(name);
    }
  }
  return { read, write, receipts, discardWorkingCopies };
}

type Stage = 'draft' | 'rewrite';
type Status = 'running' | 'failed' | 'completed';
type Lines = readonly string[];

// Keep headings and diagnostics as inert, single-line Markdown code spans.
const literal = (s: string) =>
  '`' + s.replace(/[`\r\n\u2028\u2029]/g, ' ').trim() + '`';
const items = (label: string, lines: Lines) =>
  lines.map((s) => '- ' + label + ' ' + literal(s)).join('\n');

export function createReportWorkspace(groups: readonly Lines[]) {
  const count = groups.length;
  check(count > 0);
  const id = randomUUID();
  const { write, read, receipts, discardWorkingCopies } = privateFiles(id);
  let finalReview: string | undefined;
  const parts: string[] = [];
  let status: Status = 'running';
  let pending: 'draft' | 'rewrite' | 'ready' | 'rejected' = 'draft';
  let revisions = 0;

  // The manifest is the commit point. A crash before the last rename
  // leaves an incomplete workspace even if report.md already looks final.
  function checkpoint(next: Status = 'running') {
    const files = Object.fromEntries(receipts);
    delete files['manifest.json'];
    write(
      'manifest.json',
      JSON.stringify(
        {
          id,
          status: next,
          groups: count,
          accepted: parts.length,
          revisions,
          files,
        },
        null,
        2,
      ),
    );
    status = next;
  }
  function note(...lines: string[]) {
    write(
      'review.md',
      read('review.md') + '\n' + lines.filter(Boolean).join('\n') + '\n',
    );
  }
  function fail() {
    if (status !== 'running') return;
    status = 'failed';
    // Never log raw upstream errors. If storage itself has failed, leave
    // the last non-completed checkpoint and preserve the original error.
    try {
      note('## 评审未完成', '生成已中止，未通过终审。');
    } catch {}
    try {
      checkpoint('failed');
    } catch {}
  }
  function readReport() {
    check(status !== 'failed');
    return read('report.md');
  }
  function readGroup(group: number) {
    check(
      status !== 'failed' &&
        Number.isInteger(group) &&
        group >= 1 &&
        group <= parts.length,
    );
    return read(parts[group - 1]);
  }
  function saveGroup(group: number, final: string, kind: string) {
    check(final.trim());
    const file = groupFile(group, kind);
    write(file, final.trim());
    parts[group - 1] = file;
    write('report.md', parts.map(read).join('\n\n'));
    note('### 第 ' + group + ' 组已写入全文');
    checkpoint();
  }
  function groupFile(group: number, kind: string) {
    return 'group-' + String(group).padStart(2, '0') + '.' + kind + '.md';
  }

  write(
    'outline.md',
    '# 报告提纲\n' +
      groups
        .map(
          (titles, index) =>
            '\n## 第 ' +
            (index + 1) +
            ' 组\n\n' +
            (titles.length ? items('', titles) : '按任务要求撰写全文。') +
            '\n',
        )
        .join(''),
  );
  write('review.md', '# 报告评审记录\n');
  write('report.md', '');
  checkpoint();

  return {
    id,
    readReport,
    readGroup,
    invalidate() {
      check(status === 'running' && pending === 'draft');
      parts.length = 0;
      write('report.md', '');
      note('## 补查取得新原文，旧稿及其计算已撤回，重新审核全部章节。');
      checkpoint();
    },
    readReview: () => finalReview ?? read('review.md'),
    record(
      group: number,
      stage: Stage,
      content: string,
      issues: Lines,
      diagnostics: Lines = [],
    ) {
      check(
        status === 'running' && group === parts.length + 1 && group <= count,
      );
      check(
        (stage === 'draft' || stage === 'rewrite') &&
          pending === stage &&
          content.trim(),
      );
      const file = groupFile(group, stage);
      write(file, content);
      pending = !issues.length
        ? 'ready'
        : stage === 'draft'
          ? 'rewrite'
          : 'rejected';
      note(
        '## 第 ' + group + ' 组' + (stage === 'draft' ? '初稿' : '修订稿'),
        issues.length ? items('待修正', issues) : '- 分组检查通过',
        items('核查记录', diagnostics),
      );
      checkpoint();
    },
    accept(group: number, final: string) {
      check(
        status === 'running' &&
          pending === 'ready' &&
          group === parts.length + 1,
      );
      saveGroup(group, final, 'final');
      pending = 'draft';
    },
    revise(group: number, final: string, issuesBefore: Lines) {
      check(status === 'running' && parts.length === count);
      readGroup(group);
      note('## 全文复核修订第 ' + group + ' 组', items('原问题', issuesBefore));
      saveGroup(group, final, 'revision-' + ++revisions);
    },
    finish(issues: Lines, notes: Lines = [], sources: Chunk[] = []) {
      check(status === 'running');
      try {
        check(parts.length === count);
        for (const name of receipts.keys()) read(name);
        const report = readReport();
        check(report === parts.map(read).join('\n\n'));
        note(
          '## 全文终审',
          items('评审意见', notes),
          issues.length ? items('未解决', issues) : '- 终审通过',
        );
        if (issues.length) {
          checkpoint('failed');
          throw new Error('Report verification failed');
        }
        // Only the trusted exporter may transform the verified body into links.
        const document = reportMarkdown(report, sources);
        if (document !== report) write('report.md', document);
        finalReview = read('review.md');
        discardWorkingCopies();
        checkpoint('completed');
        return report;
      } catch (error) {
        fail();
        throw error;
      }
    },
    fail,
  };
}
