import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceContext } from '../src/lib/agents/search/evidence.ts';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';
import { reviewQuoteLocations } from '../src/lib/agents/search/reportQuoteLocations.ts';

const excerpt = (content) => ({ content, metadata: { evidenceType: 'excerpt' } });
const claim = '报告显示该站有差异';
const east = '河东站与基期观测结果有差异。';
const west = '河西站与基期观测结果有差异。';

test('identical observations under different headings require both original line numbers', () => {
  const line = claim + '[1]。';
  const text = ['## 河东站', line, '~~~', line, '~~~', '## 河西站', line].join(
    '\n',
  );
  const sources = [excerpt(east + '河西站与基期观测结果没有差异。')];
  const audit = citationReview(text, sources);
  assert.deepEqual(audit.issues, []);
  assert.deepEqual(
    audit.targets.map((t) => t.focus.line),
    [2, 7],
  );
  const first = { id: 1, line: 2, claim, quote: east };
  assert.match(audit.verify([first]).join(' '), /id 2 .*line 7, sentence 1/);
  assert.ok(audit.verify([first, { ...first, id: 2 }]).length);

  const corrected = [excerpt(east + west)];
  const checks = [first, { id: 2, line: 7, claim, quote: west }];
  const reread = citationReview(text, corrected);
  assert.deepEqual(reread.verify(checks), []);
  // The first page id lists both cited lines, but its focus is still line 2.
  assert.ok(reread.verify([{ ...first, line: 7 }, checks[1]]).length);
  assert.ok(citationReview('\n' + text, corrected).verify(checks).length);
});

test('each separately cited clause keeps its own position even with identical wording', () => {
  const repeated = claim + '[1]，';
  const last = '报告显示另一站与基期相同';
  const quote = '另一站的记录与基期相同。';
  const audit = citationReview(repeated + repeated + last + '[1]。', [
    excerpt(east + quote),
  ]);
  assert.deepEqual(
    audit.targets.map(({ focus }) => [focus.sentence, focus.clause]),
    [
      [1, 1],
      [1, 2],
      [1, 3],
    ],
  );
  const first = { id: 1, line: 1, claim, quote: east };
  const second = { ...first, id: 2 };
  const third = { id: 3, line: 1, claim: last, quote };
  assert.deepEqual(audit.verify([first, second, third]), []);
  assert.match(audit.verify([first, third]).join(' '), /sentence 1, clause 2/);
  assert.ok(audit.verify([first, second, { ...third, claim }]).length);
});

test('same-line claim addresses resolve against their own web paragraph on replay', () => {
  const sources = [
    excerpt('[网页 第 1 段]\n' + east + '\n[网页 第 4 段]\n' + west),
  ];
  const text = claim + '[1]（网页第1段），' + claim + '[1]（网页第4段）。';
  const audit = citationReview(text, sources);
  const locations = reviewQuoteLocations(
    evidenceContext(sources),
    sources,
    audit.targets,
  );
  const checks = [
    { id: 1, line: 1, claim: '@c', quote: east },
    { id: 2, line: 1, claim: '@c', quote: west },
  ];
  assert.equal(locations.resolve({ evidenceChecks: checks }), undefined);
  assert.deepEqual(
    checks.map((c) => c.claim),
    [claim, claim],
  );
  const replay = citationReview(text, sources);
  assert.deepEqual(replay.verify(checks), []);
  assert.ok(replay.verify([checks[0], { ...checks[1], quote: east }]).length);
});

test('repeated references at a single occurrence share one check per source and page', () => {
  const text = claim + '[1][1,1][2]。';
  const other = '复核时河东站的差异仍然存在。';
  const audit = citationReview(text, [excerpt(east), excerpt(other)]);
  assert.deepEqual(
    audit.targets.map((t) => t.sourceIndex),
    [1, 2],
  );
  assert.deepEqual(
    audit.verify([
      { id: 1, line: 1, claim, quote: east },
      { id: 2, line: 1, claim, quote: other },
    ]),
    [],
  );
});
