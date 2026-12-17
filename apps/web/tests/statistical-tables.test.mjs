import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import {
  selectEvidence,
  evidenceContext,
} from '../src/lib/agents/search/evidence.ts';
const query = '统计局 2025年 11月 电池和传感器 产量';
const header =
  '2025年11月份工业生产主要数据\n指标 | 11月 | 1—11月\n绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）';
const row = '动力电池（亿块） | 62 | -1.2 | 861 | 2.1';
const contents = [
  '统计口径说明'.repeat(120),
  header,
  ...Array.from(
    { length: 78 },
    (_, i) => '零部件' + i + ' | 45 | 4.1 | 240 | 8.2',
  ),
  row,
  '传感器（亿个） | 59 | 1.4 | 817 | 3.0',
].join('\n');
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    query,
    url: 'https://example.gov/data',
    title: '生产数据',
    evidenceType: 'excerpt',
    ...metadata,
  },
});
const audit = (s) => createNumberAudit([s], query, true);
test('web measurements bind the physical row to its year, product, quantity and change columns', () => {
  const raw = source(selectExcerpt(contents, query, 4000));
  const prepared = selectEvidence([[raw]], 'quality');
  const preview = source(JSON.parse(evidenceContext(prepared, 700)).content);
  for (const item of [raw, prepared[0], preview]) {
    const check = audit(item);
    assert.deepEqual(
      check('2025 年 11 月动力电池产量为 62 亿块，同比下降 1.2% [1]。'),
      [],
    );
    assert.deepEqual(
      check('2025 年 1—11 月动力电池产量为 861 亿块，同比增长 2.1% [1]。'),
      [],
    );
    assert.deepEqual(
      check('2025 年前 11 个月传感器产量为 817 亿个，同比增长 3.0% [1]。'),
      [],
    );
    for (const line of [
      '2024 年 11 月动力电池产量为 62 亿块',
      '2025 年 11 月动力电池产量为 861 亿块',
      '2025 年 11 月动力电池产量增加 1.2%',
      '2025 年 11 月动力电池产量同比增长 2.1%',
      '2025 年 11 月传感器产量为 62 亿块',
      '2025 年前 11 个月传感器产量为 59 亿个',
      '2025 年 1—11 月动力电池产量为 816 亿块',
      '2025 年 1—11 月动力电池产量为 861 万块',
      '2025 年 1—11 月传感器产量为 817 亿块',
      '2025 年 1—11 月动力电池产量同比增加 2.1 个百分点',
    ])
      assert.ok(check(line + ' [1]。').length, line);
  }
});
test('unpaired, damaged, mixed and non-native web table rows do not infer units', () => {
  const text = '[网页 第 12 段]\n' + header + '\n同表 [网页 第 91 段]\n' + row;
  const claim = '11 月动力电池产量为 62 亿块，同比下降 1.2% [1]。';
  assert.deepEqual(audit(source(text))(claim), []);
  for (const item of [
    source(text.replace('同表 ', '')),
    source(text.replace('绝对量', '均价')),
    source(text.replace('2.1', '')),
    source(text.replace('1—11月', '11月')),
    source(text, { method: 'ocr' }),
    source(text, { method: 'vision' }),
    source(text.replace('[网页 第 12 段]', '[PDF 第 12 页]')),
  ])
    assert.ok(audit(item)(claim).length);
  const prose = audit(source('研究方法及讨论'));
  assert.deepEqual(prose('从 3 个角度分析前 11 个月的变化。'), []);
  assert.deepEqual(prose('第 4 块内容列出 3 套方案。'), []);
});
test('adjacent flattened tables cannot attach a second table row to the preceding year', () => {
  const raw = [
    header,
    '样本（万台） | 71 | 1.3 | 861 | 2.1',
    header.slice(header.indexOf('指标')),
    row,
    '说明'.repeat(400),
  ].join('\n');
  const selected = selectExcerpt(raw, query, 500);
  assert.ok(selected.includes(row));
  assert.doesNotMatch(selected.split('同表')[0], /2025年/);
});

test('exports preserve cited native rows with their own monthly and cumulative observations only', async () => {
  const { citedStatistics, reportMarkdown } =
    await import('../src/lib/utils/reportMarkdown.ts');
  const text = '[网页 第 12 段]\n' + header + '\n同表 [网页 第 91 段]\n' + row;
  const statement = '动力电池累计产量上升[1]。';
  const entry =
    '原表摘录 · 2025年动力电池 · 11月 62亿块（同比 -1.2%），1—11月 861亿块（同比 2.1%）';
  assert.deepEqual(
    [...citedStatistics(statement, [source(text)]).get(1)],
    [entry],
  );
  assert.ok(reportMarkdown(statement, [source(text)]).includes(entry));
  for (const item of [
    source(text.replace('2025年', '')),
    source(text.replace('11月 | 1—11月', '11月 | 11月')),
    source(text.replace('2.1', '')),
    source(text.replace('同表 ', '')),
    source(text, { method: 'ocr' }),
    source(text, { unverified: true }),
    source(text, { evidenceType: 'snippet' }),
    source(text, { url: 'file_id://local' }),
    source(text, { url: 'https://user:password@example.com/' }),
  ])
    assert.equal(citedStatistics(statement, [item]).size, 0);
  for (const raw of [
    '传感器累计量上升[1]。',
    '动力电池累计量上升[2]。',
    '`动力电池[1]`',
    '动力电池[1](https://example.com)',
  ])
    assert.equal(citedStatistics(raw, [source(text)]).size, 0);
});
