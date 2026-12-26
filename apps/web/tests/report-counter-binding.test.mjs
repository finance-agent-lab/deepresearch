import assert from 'node:assert/strict';
import test from 'node:test';
import { counterReviewer } from '../src/lib/agents/search/reportCounterReview.ts';
import { replayCounters } from '../src/lib/agents/search/reportCounterScope.ts';
import { auditProse } from '../src/lib/agents/search/reportProse.ts';

const question = '当天到站的列车是否全部准点，计划车次是否全部开行？';
const west = {
  sourceIndex: 1, page: 7,
  quote: '西站最后一班列车比时刻表晚到六分钟。',
  challenge: {
    question: '到站车次是否全部准点？', scope: '当天到站的列车',
    proposition: '当天所有到站列车都准点。',
  },
};
const north = {
  sourceIndex: 1, page: 7,
  quote: '北站原定的第一班列车因检修取消。',
  challenge: {
    question: '计划班次是否全部开行？', scope: '当日公布的时刻表',
    proposition: '当天计划班次全部开行。',
  },
};
const original = '以下记录仅涉及周一。' + west.quote + north.quote + '周二另行统计。';
const sources = [{
  content: '[PDF 第 7 页]\n' + original + '\n[PDF 第 8 页]\n周二恢复正常运行。',
  metadata: { evidenceType: 'excerpt', url: 'https://example.org/service.pdf' },
}];
const section = {
  section: '当日运行情况', gap: '', supporting: [west, north], counter: [west, north],
};
const delays = {
  counterIndex: 1, disposition: 'accepted',
  quote: '西站最后一班列车比时刻表晚到六分钟',
  line: 3, observation: '西站末班车没有按时到达',
  reason: '准点判断覆盖每一班到站列车',
  effect: '当天全线准点的判断不能成立',
};
const cancellations = {
  counterIndex: 2, disposition: 'accepted',
  quote: '北站原定的第一班列车因检修取消',
  line: 7, observation: '北站首班车并未发出',
  reason: '开行承诺适用于整张时刻表',
  effect: '计划班次全部开行的说法也不成立',
};
const chapter = {
  line: 3, interpretationLine: 5, treatment: 'analysis',
  argument: {
    judgment: delays.effect, reason: delays.reason, challenge: '其他日期需要单独核对',
  },
};
const westOnly = [
  '## 当日运行情况',
  '西站末班车没有按时到达 [1]（PDF 第 7 页）。',
  '准点判断覆盖每一班到站列车，因此当天全线准点的判断不能成立。其他日期需要单独核对。',
].join('\n\n');
const report = [
  westOnly,
  '北站首班车并未发出 [1]（PDF 第 7 页）。',
  '开行承诺适用于整张时刻表，取消的车次仍在承诺范围内。',
  '因此计划班次全部开行的说法也不成立。',
].join('\n\n');

// Use the real chapter locator. Exact quotes and page numbers alone can be
// valid even when a manuscript paraphrase refers to a different observation.
function locate(text = report, second = cancellations, evidence = section) {
  const checks = [{ ...chapter, counterChecks: [delays, second] }];
  const prose = auditProse(text, [evidence], false, checks, null);
  assert.deepEqual(prose.issues, []);
  assert.equal(prose.status, 'verified');
  return prose;
}

const delayReview = {
  id: 1, verdict: 'supported', relation: 'contradicts', fault: 'none',
  basis: '西站有一班列车晚点，足以否定全部准点。',
};
const cancellationReview = {
  id: 2, verdict: 'supported', relation: 'contradicts', fault: 'none',
  basis: '北站取消了计划中的一班列车，故没有全部开行。',
};
function reviewer(generateObject) {
  return counterReviewer({ modelId: 'gpt-4o', generateObject }, question, sources, []);
}

test('independent review carries a remote header and the entire continued record without changing the citation', async () => {
  const header = '观测地点,车站记录\n';
  const other = '东区,待确认\n';
  const prefix = '西区,"截至周一。\n';
  const body = original + '"';
  const start = header.length + other.length;
  function part(content, offset, extra) {
    return { content, metadata: {
      evidenceType: 'excerpt', page: 7, plainBody: true, method: 'native',
      tableFormat: 'csv', revision: 'same-source', start: offset, end: offset + content.length,
      url: 'https://example.org/data.csv', ...extra,
    }};
  }
  const selection = [
    part(body, start + prefix.length, {
      continuesBefore: true, tableStart: 0, tableHeaderEnd: header.length,
      tableEnd: start + prefix.length + body.length,
      firstRecordEnd: start + prefix.length + body.length, lastRecordStart: start,
    }),
    part(header, 0, { firstRecordEnd: header.length, lastRecordStart: 0 }),
    part(prefix, start, {
      continuesAfter: true, firstRecordEnd: start + prefix.length + body.length,
      lastRecordStart: start,
    }),
  ];
  let calls = 0;
  const llm = { modelId: 'gpt-4o', generateObject({ messages }) {
    calls++;
    const { records, objections } = JSON.parse(messages[1].content);
    assert.deepEqual(records.map((r) => r.text), [body, header, prefix]);
    for (const item of objections) {
      assert.deepEqual(item.recordIds, [1]);
      assert.deepEqual(item.contextRecords, [{ id: 2, position: 'before' }, { id: 3, position: 'before' }]);
    }
    return { reviews: [delayReview, cancellationReview] };
  }};
  const prose = locate();
  const result = await counterReviewer(llm, question, selection, [])(report, prose);
  assert.equal(replayCounters(report, selection, prose, result.record), undefined);
  for (const omitted of [1, 2]) {
    const incomplete = selection.filter((_, i) => i !== omitted);
    await assert.rejects(counterReviewer(llm, question, incomplete, [])(report, prose), /Incomplete original/);
  }
  assert.equal(calls, 1);
});

test('a paraphrase and its reasoning cannot stand for another objection on the same page', async () => {
  const borrowed = { ...delays, counterIndex: 2, quote: cancellations.quote };
  const prose = locate(westOnly, borrowed);
  let calls = 0;
  const inspect = reviewer(({ messages }) => {
    calls++;
    const request = JSON.parse(messages[1].content);
    assert.equal(request.question, question);
    assert.equal(request.manuscriptContext.text, westOnly);
    assert.deepEqual(request.records, [{ id: 1, sourceIndex: 1, page: 7, text: original }]);
    const [first, second] = request.objections;
    assert.deepEqual(first.recordIds, [1]);
    assert.deepEqual(second.recordIds, [1]);
    assert.equal(first.original, west.quote);
    assert.equal(second.original, north.quote);
    assert.equal(second.selectedQuote, cancellations.quote);
    assert.equal(second.challenge.proposition, north.challenge.proposition);
    assert.deepEqual(second.observation, first.observation);
    assert.deepEqual(second.effect, first.effect);
    assert.ok(request.objections.every((item) => !('disposition' in item)));
    return { reviews: [delayReview, {
      ...cancellationReview, verdict: 'unsupported', fault: 'observation',
      basis: '引用北站取消的原文，正文却只写了西站晚点。',
    }] };
  });
  const result = await inspect(westOnly, prose);
  assert.equal(calls, 1);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0], /正文却只写了西站晚点/);
  assert.deepEqual(result.disputedClauses, [{ line: 3, claim: delays.observation }]);
  assert.equal(replayCounters(westOnly, sources, prose, result.record), result.issues[0]);
});

test('a missing last objection forces narrower batches and the final effect is still checked', async () => {
  const effect = '这个月每天都有计划车次取消';
  const badReport = report.replace(cancellations.effect, effect);
  const prose = locate(badReport, { ...cancellations, effect });
  const batches = [];
  const inspect = reviewer(({ messages }) => {
    const { objections } = JSON.parse(messages[1].content);
    batches.push(objections.map((t) => t.id));
    if (objections[0].id === 1) return { reviews: [delayReview] };
    const [last] = objections;
    assert.equal(last.observation.line, 7);
    assert.equal(last.reason.line, 9);
    assert.equal(last.effect.line, 11);
    assert.deepEqual(last.recordIds, [1]);
    return { reviews: [{
      ...cancellationReview, verdict: 'unsupported', fault: 'effect',
      basis: '末句误把计划班次的范围扩大到了其他日期。',
    }] };
  });
  const result = await inspect(badReport, prose);
  assert.deepEqual(batches, [[1, 2], [1, 2], [1], [2]]);
  assert.deepEqual(result.record.reviews.map((r) => r.id), [1, 2]);
  assert.deepEqual(result.disputedClauses, [{ line: 11, claim: effect }]);
  assert.equal(result.unlocated, false);
  assert.equal(replayCounters(badReport, sources, prose, result.record), result.issues[0]);
});

test('repairing a malformed sibling cannot erase a valid objection or an independent change of direction', async () => {
  const wrongReason = '开行承诺也包括临时加开的列车';
  const monthly = structuredClone(section);
  monthly.counter[1].challenge = {
    question: '本月计划班次的开行率是否超过九成？', scope: '整个运营月',
    proposition: '本月超过九成的计划班次实际开行。',
  };
  for (const finding of [
    { ...cancellationReview, verdict: 'unsupported', fault: 'reason', basis: '引反了' },
    { ...cancellationReview, verdict: 'unsupported', fault: 'reason',
      basis: '原文未说明临时增开的列车也适用同一时刻表。' },
    { ...cancellationReview, relation: 'indeterminate',
      basis: '单日取消一班，无法判断整月开行率是否超过九成。' },
  ]) {
    const disputedReason = finding.fault === 'reason';
    const second = disputedReason
      ? { ...cancellations, reason: wrongReason }
      : { ...cancellations, reason: '原文缺少全月计划与实发班次总数',
          effect: '无法判断整月开行率是否超过九成' };
    const text = report
      .replace(cancellations.reason, second.reason)
      .replace(cancellations.effect, second.effect);
    const prose = locate(text, second, disputedReason ? section : monthly);
    let calls = 0;
    const inspect = reviewer(({ schema, onInvalidObject }) => {
      if (++calls === 1) {
        const raw = { reviews: [{ id: 1 }, finding] };
        onInvalidObject(raw);
        return schema.parse(raw);
      }
      return { reviews: [delayReview, cancellationReview] };
    });
    const result = await inspect(text, prose);
    assert.equal(calls, 2);
    assert.deepEqual(result.record.reviews[1], finding);
    assert.equal(result.issues.length, 1);
    assert.equal(result.unlocated, finding.fault === 'none');
    assert.deepEqual(result.disputedClauses,
      finding.fault === 'none' ? [] : [{ line: 9, claim: wrongReason }]);
    assert.equal(replayCounters(text, sources, prose, result.record), result.issues[0]);
  }
});

test('the counter reader cannot authenticate an unverified or silently replaced original', async () => {
  const altered = structuredClone(sources);
  let calls = 0;
  const inspect = counterReviewer({
    modelId: 'gpt-4o',
    generateObject() {
      calls++;
      altered[0].content += '\n勘误：上述记录已经撤回。';
      return { reviews: [delayReview, cancellationReview] };
    },
  }, question, altered, []);
  altered[0].metadata.unverified = true;
  await assert.rejects(inspect(report, locate()), /verification failed/);
  assert.equal(calls, 0);
  delete altered[0].metadata.unverified;
  await assert.rejects(inspect(report, locate()), /verification failed/);
  assert.equal(calls, 1);
});

test('changing only the editor disposition cannot turn decisive contrary evidence into an exclusion', async () => {
  let calls = 0;
  const inspect = reviewer(() => {
    calls++;
    return { reviews: [delayReview, cancellationReview] };
  });
  const pass = await inspect(report, locate());
  assert.deepEqual(pass.issues, []);
  const reversed = locate(report, { ...cancellations, disposition: 'excluded' });
  const rejected = await inspect(report, reversed);
  assert.equal(calls, 1);
  assert.equal(rejected.issues.length, 1);
  assert.equal(rejected.unlocated, true);
  assert.deepEqual(rejected.disputedClauses, []);
  assert.ok(replayCounters(report, sources, reversed, pass.record));
  assert.equal(replayCounters(report, sources, reversed, rejected.record), rejected.issues[0]);
});

test('replay binds the complete draft, source revision, exact proposition and all independent findings', async () => {
  const prose = locate();
  const inspect = reviewer(() => ({ reviews: [delayReview, cancellationReview] }));
  const { record, issues } = await inspect(report, prose);
  assert.deepEqual(issues, []);
  assert.equal(replayCounters(report, sources, prose, JSON.parse(JSON.stringify(record))), undefined);
  const revised = report + '\n\n本次结论不涉及节假日安排。';
  assert.ok(replayCounters(revised, sources, locate(revised), record));
  const corrected = structuredClone(sources);
  corrected[0].content = corrected[0].content.replace('周二另行统计。', '勘误：上述北站取消记录已撤回。');
  assert.ok(replayCounters(report, corrected, prose, record));
  const different = structuredClone(section);
  different.counter[1].challenge.proposition = '当天至少有一个计划班次开行。';
  assert.ok(replayCounters(report, sources, locate(report, cancellations, different), record));
  assert.ok(replayCounters(report, sources, prose, { ...record, reviews: [delayReview] }));
  assert.ok(replayCounters(report, sources, prose, undefined));
});
