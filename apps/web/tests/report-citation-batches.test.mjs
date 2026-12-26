import assert from 'node:assert/strict';
import test from 'node:test';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import { citationBatchSize, reviewCitations } from '../src/lib/agents/search/reportCitationBatches.ts';

const modelId = 'gpt-4o';
const claim = '报告显示该站有差异';
const evidence = '复测时各站相对于自身基期的观测结果都有差异。';
const excerpt = (content) => ({ content, metadata: { evidenceType: 'excerpt' } });
const sources = [excerpt('这份材料没有被该段引用。'.repeat(120)), excerpt(evidence)];
const prose = (count) => Array.from({ length: count }, (_, i) =>
  '## 站点' + (i + 1) + '\n' + claim + '[2]。').join('\n');
const answer = (t) => ({
  id: t.id, line: t.focus.line, verdict: 'supported', claim: '@c', quote: evidence,
  basis: '复测的站点均在同一范围内。',
});
const run = (text, respond, records = sources) => {
  const grounding = citationReview(text, records);
  const job = reviewCitations({
    modelId,
    generateObject({ messages }) {
      return { reviews: respond(JSON.parse(messages[1].content)) };
    },
  }, '判断每个站点的变化。', text, records, [], grounding, '');
  return { grounding, job };
};

test('dense citation reviews cover repeated observations through the last batch and replay on the original text', async () => {
  const size = citationBatchSize(modelId);
  const n = 2 * size + 3;
  const text = prose(n);
  const seen = [];
  const { grounding, job } = run(text, ({ citationTargets, paragraphs, manuscriptContext, structure }) => {
    assert.ok(citationTargets.length <= size);
    assert.equal(manuscriptContext.text, text);
    for (const target of citationTargets) {
      const row = paragraphs.find((p) => p.line === target.focus.line);
      assert.equal(structure.find((s) => s.line === row.headingLines[0]).text, '## 站点' + target.id);
      assert.equal(row.text, claim + '[2]。');
      assert.deepEqual(target.lines, [target.focus.line]);
      assert.equal(target.focus.line, 2 * target.id);
      seen.push(target.id);
    }
    return citationTargets.map(answer);
  });
  const result = await job;
  assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i + 1));
  assert.equal(result.batches, 3);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(grounding.verify(result.checks), []);
  assert.equal(result.checks.at(-1).claim, claim);
  assert.equal(result.checks.at(-1).line, n * 2);
  assert.ok(grounding.verify(result.checks.slice(0, -1)).length);
});

test('a local citation request retains co-cited originals and their global indices', async () => {
  const records = [...sources, excerpt(evidence + '样本包含全部站点。')];
  const text = '## 东站\n' + claim + '[2,3]。';
  let local = 0;
  const { job } = run(text, ({ manuscriptContext, numberedEvidence, citationTargets, paragraphs, structure }) => {
    if (manuscriptContext.text) {
      assert.equal(numberedEvidence[0].index, 1);
      throw Object.assign(new Error('large'), { code: 'context_length_exceeded' });
    }
    local++;
    assert.deepEqual(numberedEvidence.map((r) => r.index), [2, 3]);
    assert.equal(numberedEvidence[1].content, records[2].content);
    assert.deepEqual(paragraphs[0].headingLines, [1]);
    assert.deepEqual(structure, [{ line: 1, text: '## 东站' }]);
    return citationTargets.map(answer);
  }, records);
  assert.equal((await job).checks.length, 2);
  assert.equal(local, 1);
});

test('an objection at the end survives a malformed sibling and cannot yield partial evidence checks', async () => {
  const n = citationBatchSize(modelId) + 2;
  let lastCalls = 0;
  const { job } = run(prose(n), ({ citationTargets }) => {
    if (citationTargets.at(-1).id === n && !lastCalls++) {
      return [{ id: n, line: 2 * n, verdict: 'unsupported', basis: '未覆盖末站。' }];
    }
    return citationTargets.map(answer);
  });
  const result = await job;
  assert.equal(lastCalls, 2);
  assert.deepEqual(result.checks, []);
  assert.equal(result.issues.length, 1);
  assert.ok(result.issues[0].includes('第 ' + (2 * n) + ' 行'));
  assert.ok(result.issues[0].includes('未覆盖末站'));
  assert.deepEqual(result.disputedClauses, [{ line: n * 2, claim: claim + '[2]。' }]);
});

test('an objection to an ordinary use on a page with a focused claim survives a protocol retry', async () => {
  const ordinary = '西站也有差异[2]。';
  const text = claim + '[2]。\n' + ordinary;
  let calls = 0;
  const { job } = run(text, ({ citationTargets }) => {
    assert.equal(citationTargets.length, 1);
    assert.deepEqual(citationTargets[0].lines, [1, 2]);
    if (++calls === 1) return [{
      id: 1, line: 2, verdict: 'unsupported', basis: '西站不在样本中。',
    }];
    return citationTargets.map(answer);
  });
  const result = await job;
  assert.equal(calls, 2);
  assert.deepEqual(result.checks, []);
  assert.deepEqual(result.disputedClauses, [{ line: 2, claim: ordinary }]);
});

test('a long table citing one source is replayable by row group and shares the header', async () => {
  const count = 403;
  const header = '| 站点 | ' + '各站复测时的实测结果'.repeat(10) + ' |';
  const rows = Array.from({ length: count }, (_, i) => '| 站点' + (i + 1) + ' | 有差异[2] |');
  const text = ['## 站点记录', header, '|---|---|', ...rows].join('\n');
  const seen = [];
  const { job, grounding } = run(text, ({ citationTargets, paragraphs, structure }) => {
    assert.equal(structure.filter((s) => s.text === header).length, 1);
    assert.ok(paragraphs.every((p) => p.headerLine === 2));
    return citationTargets.map((t) => {
      seen.push(...t.lines);
      return {
        id: t.id, line: t.lines.at(-1), claim: '有差异', quote: evidence,
        verdict: 'supported', basis: '复测覆盖所有站点。',
      };
    });
  });
  const reviewed = await job;
  assert.ok(reviewed.batches > 1);
  assert.deepEqual(seen.sort((a, b) => a - b), rows.map((_, i) => i + 4));
  assert.deepEqual(grounding.verify(reviewed.checks), []);
  const swapped = reviewed.checks.map((c) => ({ ...c, line: 4 }));
  assert.ok(grounding.verify(swapped).length);
});

test('a nearby line cannot replace the focused one and a sibling cannot lend its web paragraph', async () => {
  const body = claim + '[2]（网页第1段），' + claim + '[2]（网页第4段）。';
  const other = '河西站与上期相比的观测读数有所变化。';
  const records = [sources[0], excerpt('[网页 第 1 段]\n' + evidence + '\n[网页 第 4 段]\n' + other)];
  const badQuote = run(body, ({ citationTargets }) => citationTargets.map(answer), records);
  await assert.rejects(badQuote.job, (e) => e.stage === 'report.citations.read');
  const badLine = run(prose(2), ({ citationTargets }) =>
    citationTargets.map((t) => ({ ...answer(t), line: 2 })));
  await assert.rejects(badLine.job, (e) => e.stage === 'report.citations.read');
});
