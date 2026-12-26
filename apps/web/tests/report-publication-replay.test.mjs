import assert from 'node:assert/strict';
import test from 'node:test';
import { reportDigest } from '../src/lib/utils/reportIntegrity.ts';
import { reviewPublication } from '../../../scripts/inspect-research.mjs';

const parts = ['## 正文\r\n第一段。', '\r\n\r\n第二段，含𠮷字。', '\n\n勘误仅限周末。'];
const answer = parts.join('');
const digest = (s) => reportDigest(s, [], '');
const writer = {
  publicationVersion: 1,
  characters: answer.length,
  manuscript: digest(answer),
};
const event = (name, data) => ({ name: 'report.publish' + name, data, afterWriter: true });
function receipts(chunks = parts) {
  const counts = { blocks: chunks.length, characters: answer.length };
  let end = 0;
  return [
    event('', { ...counts, version: 1 }),
    ...chunks.map((chunk, index) => {
      const start = end;
      end += chunk.length;
      return event('.block', { block: index + 1, start, end, digest: digest(chunk) });
    }),
    event('.end', counts),
  ];
}

test('replay validates the original boundaries, including CRLF, a surrogate pair and the final correction', () => {
  for (const chunks of [parts, [parts[0] + parts[1], parts[2]]]) {
    const replay = reviewPublication(answer, writer, receipts(chunks));
    assert.deepEqual(replay, { status: 'verified', blocks: chunks.length, characters: answer.length });
  }
  assert.equal(reviewPublication(answer.replace('周末', '周一'), writer, receipts()).status, 'failed');
  assert.equal(reviewPublication(answer, writer, []).status, 'failed');
  assert.equal(reviewPublication(answer, {}, [event('', { blocks: 3 })]).status, 'unavailable');
});

test('preparation, an interrupted stream and a changed middle block cannot prove publication', () => {
  for (const change of [
    (rows) => rows.splice(1), (rows) => rows.pop(), (rows) => rows.splice(2, 1),
    (rows) => rows.splice(3, 1), (rows) => rows.push(rows.at(-1)),
    (rows) => { rows[1].afterWriter = false; },
    (rows) => { rows[2].data.start--; }, (rows) => { rows[2].data.block = 1; },
    (rows) => { rows[2].data.digest = digest(parts[1].replace('二', '三')); },
    (rows) => { rows.at(-1).data.characters--; },
  ]) {
    const rows = receipts();
    change(rows);
    assert.equal(reviewPublication(answer, writer, rows).status, 'failed');
  }
  const cut = answer.indexOf('𠮷') + 1;
  const broken = receipts([answer.slice(0, cut), answer.slice(cut)]);
  assert.equal(reviewPublication(answer, writer, broken).status, 'failed');
});
