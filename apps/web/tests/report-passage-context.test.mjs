import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  auditMeasurements, inferenceScope, invalidAssessment, rebuttalProof,
} from '../src/lib/agents/search/reportInferenceScope.ts';
import { inferenceReviewer } from '../src/lib/agents/search/reportInference.ts';
import { logicReviewer } from '../src/lib/agents/search/reportLogic.ts';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import { reviewCitations } from '../src/lib/agents/search/reportCitationBatches.ts';
import { reviewPassages } from '../src/lib/agents/search/reportPassageContext.ts';

const original = (content, extra = {}) => ({
  content, metadata: { evidenceType: 'excerpt', ...extra },
});
const part = (content, start, extra = {}) => original(content, {
  plainBody: true, revision: 'station-ledger', start, end: start + content.length, ...extra,
});
const beginning = '覆盖范围仅为冬季，';
const subject = '东站工作日';
const middle = '开行列车总数增加十二班';
const end = '，仅限试运行，夜间班次取消。';
const offset = beginning.length + subject.length;
// The first source was published before the three earlier/later context
// records. Arrival order must not replace their original physical order.
const sources = [
  part(middle, offset, { continuesBefore: true, continuesAfter: true }),
  part(end, offset + middle.length, { continuesBefore: true }),
  part(subject, beginning.length, { continuesBefore: true, continuesAfter: true }),
  part(beginning, 0, { continuesAfter: true }),
];
const report = '报告显示开行列车总数增加十二班[1]。';
const request = { question: '核对开行范围。', sections: [], analysis: '' };
const modelId = 'gpt-4o';
function connected(body) {
  const link = body.passageLinks['1.1'];
  assert.deepEqual(link.before.map((k) => body.adjacentText[k]), [beginning, subject]);
  assert.deepEqual(link.after.map((k) => body.adjacentText[k]), [end]);
  assert.deepEqual(link.missing, []);
}

test('the causal and directional readers both receive the connected observation without new evidence ids', async () => {
  const seen = [];
  const model = {
    modelId,
    async generateObject({ schema, messages }) {
      const body = JSON.parse(messages[1].content);
      if (schema.shape.relations) {
        return { relations: [{ id: 1, kind: 'argument', links: [{
          premise: '冬季工作日试运行期间增加班次',
          proposition: '列车班次可能增加', force: 'supports', changeFrom: null,
        }] }] };
      }
      connected(body);
      assert.deepEqual(body.passages.map((p) => p.id), ['1.1']);
      assert.equal(body.passages[0].text, middle);
      if (schema.shape.judgments) {
        assert.deepEqual(body.pairs[0].evidence, ['1.1']);
        seen.push('direction');
        return { judgments: [{
          id: 1, direction: 'favors', necessary: false,
          evidence: ['1.1'], basis: '试运行期间有增加。',
        }] };
      }
      assert.deepEqual(body.targets[0].evidence, ['1.1']);
      seen.push('causal');
      return { reviews: [{
        id: 1, verdict: 'noncausal', evidence: ['1.1'],
        basis: '这里只报告增加的班次。', alternative: '', test: '',
      }] };
    },
  };
  await inferenceReviewer(model, sources, [], request)(report);
  await logicReviewer(model, sources, [], request)(report);
  assert.deepEqual(seen, ['causal', 'direction']);
});

test('context cannot qualify a measurement, new evidence id or rebuttal quote', () => {
  const { select, index, payload } = inferenceScope(sources, []);
  const targets = select(report);
  const key = payload(targets).passageLinks['1.1'].after[0];
  assert.ok(invalidAssessment(targets, [{
    id: 1, verdict: 'noncausal', evidence: [key], basis: '有范围限制。',
  }]));
  assert.equal(rebuttalProof(targets[0], {
    id: 1, reason: '未引用的限定条件不可以独立用作原文证据。',
  }, { sourceIndex: 2, page: 0, text: end }, index), undefined);
  const { measurements } = auditMeasurements(index, {
    plan: { inputs: [{ sourceIndex: 2, page: 0, quote: end, id: 'night' }], steps: [] },
    results: [{ id: 'result' }],
  });
  assert.deepEqual(measurements(targets[0]), []);
});

test('a verified multiline input survives both literal CRLF and legacy marked lines without joining rows', () => {
  const quote = '本期读数如下\r\n东区 120';
  for (const source of [
    original(quote, { plainBody: true }),
    original('[网页 第 7 段]\r\n' + quote),
  ]) {
    const { select, index } = inferenceScope([source], []);
    const { measurements } = auditMeasurements(index, {
      plan: {
        inputs: [
          { sourceIndex: 1, page: 0, quote, id: 'east' },
          { sourceIndex: 1, page: 0, quote: quote.replace('\r\n', ''), id: 'joined' },
        ],
        steps: [],
      },
      results: [{ id: 'result' }],
    });
    assert.deepEqual(measurements(select('本期记录东区读数[1]。')[0]), ['east']);
  }
});

test('a partial chain is explicit and cannot bridge a missing slice, different revision or recognition layer', () => {
  const damaged = part(subject, beginning.length, {
    continuesBefore: true, continuesAfter: true, needsReview: true,
  });
  for (const other of [[], [damaged], [part(subject, beginning.length, {
    continuesBefore: true, continuesAfter: true, revision: 'superseded',
  })]]) {
    const { select, payload } = inferenceScope([sources[0], sources[3], ...other], []);
    const body = payload(select(report));
    assert.deepEqual(body.adjacentText, {});
    assert.ok(body.passageLinks['1.1'].missing.includes('after'));
    assert.doesNotMatch(JSON.stringify(body), /覆盖范围仅为冬季|东站工作日/);
  }
});

test('a remote header survives even when a cited window ends in prose, and is shared once per batch', () => {
  const header = '站点 | 基期 | 本期\n单位 | 班 | 班\n';
  const detail = '东站 | 12 | 18\n表后还有别的说明。';
  const meta = { tableStart: 0, tableHeaderEnd: header.length, tableEnd: 200 };
  const records = [
    part(detail, 200 - detail.indexOf('\n'), meta),
    part(header, 0),
    part('西站 | 16 | 19', 80, meta),
  ];
  const { select, payload } = inferenceScope(records, []);
  const body = payload(select('东站增开六班[1]。西站增开三班[3]。'));
  assert.deepEqual(Object.values(body.adjacentText), [header]);
  assert.deepEqual(body.passageLinks['1.1'].before, body.passageLinks['3.1'].before);
  assert.deepEqual(body.passages.map((p) => p.id), ['1.1', '3.1']);
});

test('a local reader may see only the neighbors of the cited physical page', () => {
  const first = '北站十二班';
  const second = '南站二十班';
  const original = first + second;
  const meta = { plainBody: false, page: 1 };
  const sources = [
    part(original, 0, {
      ...meta, continuesAfter: true,
      pdfSegments: [
        { page: 1, start: 0, body: 0, end: first.length, method: 'native' },
        { page: 2, start: first.length, body: first.length, end: original.length, method: 'native' },
      ],
    }),
    part(end, original.length, {
      ...meta, page: 2, continuesBefore: true,
      pdfSegments: [
        { page: 2, start: -second.length, body: -second.length, end: end.length, method: 'native' },
      ],
    }),
  ];
  const scope = reviewPassages(sources);
  assert.deepEqual(scope.citedContext(['北站[1]（PDF 第 1 页）。']), {});
  const secondPage = scope.citedContext(['南站[1]（PDF 第 2 页）。']);
  assert.deepEqual(Object.keys(secondPage.passageLinks), ['1.2']);
  assert.deepEqual(Object.values(secondPage.adjacentText), [end]);
});

test('an explicitly continued web table carries its header one way only', () => {
  const header = '区域 | 上年 | 今年';
  const line = '西区 | 22 | 17';
  const source = original('[网页 第 6 段]\n' + header + '\n同表 [网页 第 8 段]\n' + line);
  const { select, payload } = inferenceScope([source], []);
  const detail = payload(select('西区减少了[1]（网页第8段）。'));
  assert.deepEqual(detail.passages.map((p) => p.text), [line]);
  assert.deepEqual(Object.values(detail.adjacentText), [header]);
  const title = payload(select('该表比较今年和上年[1]（网页第6段）。'));
  assert.deepEqual(title.passages.map((p) => p.text), [header]);
  assert.equal(title.adjacentText, undefined);
});

test('a literal tag in an upload cannot remove its opening qualification or create a new paragraph address', () => {
  const body = '尚未复核。\n[网页 第 8 段]\n仅供举例。';
  for (const meta of [{ plainBody: true }, { retrievalMethod: 'original', fileId: 'file' }]) {
    const sources = [original(body, meta)];
    const { select, payload } = inferenceScope(sources, []);
    assert.equal(payload(select('报告展示样例[1]。')).passages[0].text, body);
    const falseAddress = '报告展示样例[1]（网页第8段）。';
    assert.deepEqual(select(falseAddress)[0].evidence, []);
    assert.ok(citationReview(falseAddress, sources).issues.length);
  }
});

test('local citation review keeps the original number and supplies recovered context separately', async () => {
  const records = [...sources, original('未被引用的其他材料。'.repeat(1000))];
  const grounding = citationReview(report, records);
  let seen = 0;
  const model = {
    modelId,
    async generateObject({ messages }) {
      const body = JSON.parse(messages[1].content);
      if (body.manuscriptContext.text)
        throw Object.assign(new Error('large'), { code: 'context_length_exceeded' });
      seen++;
      connected(body);
      assert.deepEqual(body.numberedEvidence.map((r) => r.index), [1]);
      return { reviews: [{
        id: 1, line: 1, claim: '@c', quote: middle,
        verdict: 'supported', basis: '原始记录载明了增加的班次。',
      }] };
    },
  };
  const result = await reviewCitations(model, request.question, report, records, [], grounding, '');
  assert.equal(seen, 1);
  assert.deepEqual(result.issues, []);
});
