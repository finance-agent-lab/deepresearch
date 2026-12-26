import test from 'node:test';
import { reviewedWindows } from './research-fixtures.mjs';
import assert from 'node:assert/strict';
import { getEncoding } from 'js-tiktoken';
import { countTokens, modelCapacity } from '../src/lib/models/context.ts';
import {
  partitionOriginal,
  originalReader,
  retainedContext,
} from '../src/lib/agents/search/sourceWindows.ts';
import { csvBoundaries, tableRuns } from '../src/lib/agents/search/sourceBoundaries.ts';
import {
  evidenceContext,
  evidenceTokens,
} from '../src/lib/agents/search/evidence.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { evidencePassages } from '../src/lib/utils/pdfEvidence.ts';
import { locatedTexts } from '../src/lib/agents/search/reportWebParagraphs.ts';

const budget = { ...reportBudget('gpt-4o', ''), evidenceTokens: 2048 };
const original = (content, props = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://example.org/doc',
    plainBody: true,
    ...props,
  },
});
const client = (select) => ({
  modelId: 'gpt-4o',
  generateObject({ messages }) {
    const [, need, ...lines] = messages[1].content.split('\n');
    const rows = lines.map(JSON.parse);
    assert.ok(countTokens(lines.join('\n'), budget) <= budget.evidenceTokens);
    return reviewedWindows(rows, (row) => select(row, need));
  },
});
function lossless(parts, body) {
  assert.ok(parts.length > 1);
  const graphemes = new Intl.Segmenter('und').segment(body);
  let at = 0;
  for (const { content, metadata: m } of parts) {
    assert.equal(m.start, at);
    assert.equal(graphemes.containing(at).index, at);
    assert.equal(content, body.slice(m.start, m.end));
    assert.ok(content.length);
    at = m.end;
  }
  assert.equal(at, body.length);
  assert.equal(parts.map((s) => s.content).join(''), body);
}

test('source windows preserve Unicode clusters, CRLF and intact short sentences on one long line', () => {
  for (const text of [
    'e\u0301👨‍👩‍👧‍👦🇯🇵'.repeat(501),
    '科研项目在样本甲中达到目标，但调整季节因素之后并未显著优于同期对照。'.repeat(
      130,
    ),
    'A measurement of 1,220.91 units was below the target of 1,290.01. '.repeat(
      159,
    ),
    '古籍标题\r\n' + '正文含脚注。\r\n'.repeat(385),
  ]) {
    const windows = partitionOriginal(original(text), budget, 256);
    lossless(windows, text);
    if (text.includes('。') || text.includes('units'))
      assert.ok(windows.slice(0, -1).every((w) => /[。.\n]$/.test(w.content)));
    assert.ok(windows.every((w) => evidenceTokens([w], budget) <= 256));
  }
});

test('a first-pass observation across an unavoidable cut is recovered verbatim and pinned at the same location', async () => {
  const quote = '出现缺口调整前的观测值未显示上升趋势';
  const text =
    '该组的统计材料'.repeat(600) + quote + '研究方案说明文'.repeat(600);
  const source = original(text);
  const parts = partitionOriginal(source, budget, 256);
  assert.ok(parts.every((s) => !s.content.includes(quote)));
  let seen = 0;
  const reader = originalReader(
    client((r, need) => {
      if (need === 'all') return true;
      if (need) return false;
      if (!((r.precedingContext ?? '') + r.content).includes(quote))
        return false;
      seen++;
      return true;
    }),
    budget,
    'audit',
  );
  const selected = await reader.select([[source]]);
  assert.ok(seen);
  assert.equal(selected.length, 1);
  assert.ok(selected[0].content.includes(quote));
  assert.equal(
    selected[0].content,
    text.slice(selected[0].metadata.start, selected[0].metadata.end),
  );
  assert.ok(evidenceTokens(selected, budget) <= budget.evidenceTokens);
  assert.ok(!evidenceContext(selected).includes('precedingContext'));
  const pins = [{ source: selected[0], quote, required: true }];
  const pinned = await reader.select([[source]], pins, [], 'new question');
  assert.deepEqual(pinned, selected);
  const rest = await reader.supplement(pinned, [], 'all', 100000);
  lossless(
    [...rest, ...pinned].sort((a, b) => a.metadata.start - b.metadata.start),
    text,
  );
});

test('newly pinned originals invalidate a stale cut even when two copies contribute anchors', async () => {
  const text = Array.from(
    { length: 390 },
    (_, i) => 'year ' + i + ' research sample.',
  ).join('\r\n');
  const row = original(text);
  const reader = originalReader(
    client(() => false),
    budget,
    'verify',
  );
  assert.deepEqual(await reader.select([[row]]), []);
  const anchors = partitionOriginal(row, budget, 256)
    .slice(0, 2)
    .map(({ metadata: { end } }) => ({
      source: structuredClone(row),
      quote: text.slice(end - 15, end + 14),
      required: true,
    }));
  const chosen = await reader.select([[row]], anchors);
  assert.ok(
    anchors.every((a) => chosen.some((r) => r.content.includes(a.quote))),
  );
});

test('quoted CSV records use physical offsets and retain the original header for a distant correction', async () => {
  const header = '\uFEFF"站点","统计,范围","工作日\r\n末班车"\r\n';
  const body = '东站,"范围内含""周末""\r\n以及节假日",无数据\r\n';
  const tail = '西站,"仅工作日,不含周末",二十二点';
  const text = header + body.repeat(400) + tail;
  const points = csvBoundaries(text);
  assert.equal(points.length, 403);
  assert.equal(points[1], header.length);
  const source = original(text, { tableFormat: 'csv', method: 'native' });
  const parts = partitionOriginal(source, budget, 320);
  lossless(parts, text);
  for (const part of parts) {
    assert.ok(points.includes(part.metadata.start));
    assert.ok(points.includes(part.metadata.end));
  }
  const reader = originalReader(client((r) => r.content.includes(tail)), budget, 'audit');
  const chosen = await reader.select([[source]]);
  assert.ok(chosen[0].content.startsWith(header));
  const last = chosen.at(-1);
  assert.ok(last.content.endsWith(tail));
  assert.equal(last.metadata.tableHeaderEnd, header.length);
  const anchors = [{ source: last, quote: tail, required: true }];
  assert.deepEqual(retainedContext(chosen)(anchors), []);
  assert.ok(retainedContext([last])(anchors).some((gap) => gap.kind === 'tableHeader'));
  assert.deepEqual(tableRuns(text), []);
  assert.throws(() => csvBoundaries(text + '\n站台,"未结束'), /Incomplete original/);
});

test('CSV groups do not share headers across empty records, notes or changes in field count', () => {
  const groups = [
    '地区,元\r\n甲,1\r\n',
    '地区,万元\r\n乙,2\r\n',
    '地区,日期,元\r\n丙,"周一\r\n周二",3\r\n',
    '地区,元\r\n丁,4',
  ];
  const text = groups[0] + '\r\n' + groups[1] + groups[2] + '附注\r\n' + groups[3];
  const tables = tableRuns(text, 'csv');
  assert.deepEqual(tables.map((r) => text.slice(r.start, r.end)), groups);
  assert.equal(text.slice(tables[1].start, tables[1].headerEnd), '地区,万元\r\n');
  assert.deepEqual(tableRuns('首页\n简介\n关于我们', 'csv'), []);
});

test('short CSV inputs take the same record validation path as large documents', async () => {
  for (const tail of ['"未闭合', '"第一行"后缀', ' "跨行\n说明"', '前缀"']) {
    const row = original('编号,说明\n1,' + tail, { tableFormat: 'csv', method: 'native' });
    assert.throws(() => partitionOriginal(row, budget, 2048), /Incomplete original/);
    const reader = originalReader(client(() => true), budget, 'audit');
    await assert.rejects(reader.select([[row]]), /Incomplete original/);
  }
});

test('a sentence or line inside a long field cannot conceal a missing piece of that record', () => {
  const quote = '末项勘误取代原始数值';
  const text = '对象,备注,数量\n西区,"' + '早期观测。\r\n'.repeat(600) + quote + '",12';
  const source = original(text, { tableFormat: 'csv', method: 'native' });
  const parts = partitionOriginal(source, budget, 320);
  lossless(parts, text);
  const final = parts.at(-1);
  const anchor = { source: final, quote, required: true };
  assert.ok(final.content.includes(quote));
  assert.deepEqual(retainedContext(parts)([anchor]), []);
  const missing = parts.filter((_, i) => i !== Math.floor(parts.length / 2));
  assert.ok(retainedContext(missing)([anchor]).some((gap) => gap.kind === 'before'));
});

test('a flattened table keeps its second row of periods or units with the group heading', () => {
  const rows = ['区域 | 交付 | 交付', '项目 | 上年 | 本年'];
  const text = [...rows, '东部 | 十 | 十二', '西部 | 九 | 八'].join('\r\n');
  const [span] = tableRuns(text);
  assert.equal(text.slice(span.start, span.headerEnd), rows.join('\r\n'));
});

for (const separator of ['\t', '|']) {
  test('sentence punctuation inside a long ' + (separator === '\t' ? 'tab' : 'pipe') +
    ' table row keeps its subject, qualifiers and amount connected', async () => {
    const lead = ['部门', '范围', '金额'].join(separator) + '\r\n' +
      ['前期', '全部', '元'].join(separator) + '\r\n' +
      ['乙部', '全部', '十元'].join(separator) + '\r\n';
    const subject = '甲部门仅计境内合同';
    const quote = '本期必须扣除历史退款。';
    const amount = '末段修订值为一百万元';
    const row = [subject, '前期明细。'.repeat(400) + quote + '调整说明。'.repeat(400), amount]
      .join(separator);
    const tail = ['丙部', '海外', '二十元'].join(separator);
    const body = lead + row + '\r\n' + tail;
    const record = original(body);
    const parts = partitionOriginal(record, budget, 320);
    lossless(parts, body);
    const center = parts.find((part) => part.content.includes(quote));
    assert.equal(center.metadata.firstRecordEnd, lead.length + row.length);
    assert.equal(center.metadata.lastRecordStart, lead.length);
    assert.equal(center.metadata.continuesBefore, true);
    assert.equal(center.metadata.continuesAfter, true);
    const pin = { source: center, quote, required: true };
    const related = new Set();
    assert.deepEqual(retainedContext(parts)([pin], undefined, related), []);
    assert.ok([...related].some((part) => part.content.includes(subject)));
    assert.ok([...related].some((part) => part.content.includes(amount)));
    assert.ok(![...related].some((part) => part.content.includes(tail)));
    for (const [field, kind] of [[subject, 'before'], [amount, 'after']]) {
      const partial = parts.filter((part) => !part.content.includes(field));
      assert.ok(retainedContext(partial)([pin]).some((gap) => gap.kind === kind));
    }

    const reader = originalReader(client((r) => r.content.includes(quote)), budget, 'audit');
    const chosen = await reader.select([[record]]);
    const source = chosen.find((part) => part.content.includes(quote));
    const anchors = [{ source, quote, required: true }];
    const missing = reader.missingContext(anchors);
    assert.ok(missing.some((gap) => gap.kind === 'before'));
    assert.ok(missing.some((gap) => gap.kind === 'after'));
    const restored = reader.restoreContext(missing, 100000);
    assert.ok(restored.some((part) => part.content.includes(subject)));
    assert.ok(restored.some((part) => part.content.includes(amount)));
    assert.deepEqual(reader.missingContext(anchors), []);
    assert.deepEqual(retainedContext([...chosen, ...restored])(anchors), []);
  });
}

test('continued tabular data retain their original header as separate evidence', async () => {
  const header = '地点 | 样本数 | 单位\r\n';
  const row = '最后地点 | 566 | 毫克';
  const body = header + '采样地 | 1 | 克\r\n'.repeat(850) + row;
  const reader = originalReader(
    client((r) => r.content.includes(row)),
    budget,
    'audit',
  );
  const chosen = await reader.select([[original(body)]]);
  assert.equal(chosen.length, 2);
  assert.ok(chosen[0].content.startsWith(header));
  assert.ok(chosen[1].content.endsWith(row));
  assert.ok(!chosen[1].content.includes(header));
  assert.equal(chosen[1].metadata.tableStart, 0);
  assert.ok(
    reader.omitted() > 0 &&
      evidenceTokens(chosen, budget) <= budget.evidenceTokens,
  );
});

test('a continued web paragraph keeps its own address, and a new paragraph resets OCR status', () => {
  const a = '[网页 第 27 段]\r\n[OCR 待核]\r\n' + '疑似读数。'.repeat(400);
  const text = a + '\r\n[网页 第 28 段]\r\n' + '已核实数据。'.repeat(400);
  const spans = partitionOriginal(
    original(text, { plainBody: false }),
    budget,
    256,
  );
  lossless(spans, text);
  for (const s of spans) {
    for (const p of evidencePassages(s)) {
      const suspect = p.text.includes('疑似读数');
      assert.equal(p.needsReview, suspect);
      assert.equal(locatedTexts([p], [suspect ? 28 : 27]).length, 0);
      assert.equal(locatedTexts([p], [suspect ? 27 : 28]).length, 1);
    }
  }
});

test('supplemented original windows account for pure whitespace and do not include duplicate ranges', async () => {
  const s = original('起始记录。' + '\n'.repeat(27000) + '最后一条。');
  const reader = originalReader(
    client((r, need) => need === 'all'),
    budget,
    'read',
  );
  assert.deepEqual(await reader.select([[s]]), []);
  lossless(await reader.supplement([], [s], 'all', 100000), s.content);
  assert.equal(reader.omitted(), 0);
});

test('complete token counts agree with both installed encodings including literal special strings and unbroken input', () => {
  const material = [
    'hello <|endoftext|>!',
    '研究'.repeat(90),
    '抽样量 23,452.88% 🤷🏿‍♀️'.repeat(235),
    '𠀀𬱖漢🍉é\nあいうえお',
    ' '.repeat(130),
    'the word '.repeat(1999),
    '👶🏼👨‍👨‍👧‍👦'.repeat(8),
    'ababcd'.repeat(45),
    '\u0000aaa\r\n  Ω δ',
  ];
  for (const model of ['gpt-4', 'gpt-4o']) {
    const capacity = modelCapacity(model, '');
    const lib = getEncoding(capacity.encoding);
    for (const t of material)
      assert.equal(countTokens(t, capacity), lib.encode(t, [], []).length);
  }
});

test('an unknown encoding cannot silently become a lower token estimate', () => {
  for (const encoding of ['unknown', 'constructor', '__proto__']) {
    assert.throws(
      () => countTokens('trial', { encoding }),
      /Unsupported token encoding/,
    );
  }
});
