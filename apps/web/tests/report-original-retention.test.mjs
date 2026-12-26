import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Exercise the compressed storage boundary without creating a 64 MiB
// fixture. Only oversized results in this isolated module have a fake size.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (
      specifier === 'node:zlib' &&
      context.parentURL?.endsWith('/originals.ts?capacity')
    ) {
      const stub = `
        import { deflateRawSync as compress } from 'node:zlib';
        export { inflateRawSync } from 'node:zlib';
        export const deflateRawSync = (text, opts) => text.startsWith('Large')
          ? { length: 64 * 1024 * 1024 }
          : compress(text, opts);
      `;
      return next('data:text/javascript,' + encodeURIComponent(stub), context);
    }
    return next(specifier, context);
  },
});
const { readReportCandidate, readReportEvidence, readingStatus } =
  await import('../src/lib/agents/search/researcher/actions/search/originals.ts?capacity');
hooks.deregister();

const source = (query) => ({
  content: '',
  metadata: { url: 'https://example.org/report', title: 'Report', query },
});
const large = {
  title: 'Original',
  content: 'Large record of the measured amount. Corrected to 25.',
};

test('an oversized rejected reading can answer another question once, sharing the retry', async () => {
  const session = {};
  let calls = 0;
  const read = async () => {
    calls++;
    return large;
  };
  const misses = [];
  const unrelated = source('geothermal');
  const related = source('measured');
  const rejected = await readReportCandidate(session, unrelated, read, (why) =>
    misses.push(why),
  );
  assert.equal(rejected, undefined);
  assert.deepEqual(misses, ['off_topic']);
  assert.equal(readingStatus(session, unrelated), 'skip');
  assert.equal(readingStatus(session, related), 'retry');
  const [first, second] = await Promise.all([
    readReportCandidate(session, related, read),
    readReportCandidate(session, source('corrected'), read),
  ]);
  assert.equal(first.result.content, large.content);
  assert.equal(second.delivered(), false);
  first.accept();
  assert.equal(second.delivered(), true);
  assert.equal(readingStatus(session, source('amount')), 'skip');
  assert.equal(await readReportEvidence(session, related, read), undefined);
  assert.equal(calls, 2);
});

test('a discarded candidate can be read explicitly and a smaller retry can be cached', async () => {
  const session = {};
  let calls = 0;
  const revised = { title: 'Revised', content: 'The measured amount is 24.' };
  const read = async () => (++calls === 1 ? large : revised);
  const prior = await readReportCandidate(session, source('measured'), read);
  assert.equal(prior.result.content, large.content);
  // A ranked wave can discard a duplicate or fail before calling accept().
  assert.equal(readingStatus(session, source()), 'retry');
  for (let i = 0; i < 2; i++) {
    const result = await readReportEvidence(session, source(), read);
    assert.equal(result.content, revised.content);
    assert.equal(result.metadata.title, revised.title);
  }
  assert.equal(calls, 2);
});

test('storage pressure never reopens an accepted original or a third attempt', async () => {
  for (const accepted of [true, false]) {
    const session = {};
    let calls = 0;
    const read = async () => {
      calls++;
      return large;
    };
    const first = await readReportCandidate(session, source('amount'), read);
    if (accepted) first.accept();
    else await readReportCandidate(session, source('corrected'), read);
    assert.equal(readingStatus(session, source('measured')), 'skip');
    assert.equal(await readReportEvidence(session, source(), read), undefined);
    assert.equal(calls, accepted ? 1 : 2);
  }
});

test('a remaining PDF interruption keeps verified pages and the exact gap through reuse', async () => {
  const session = {};
  const pdf = {
    totalPages: 900,
    scannedPages: 712,
    readablePages: 711,
    partialPage: 712,
    truncated: 'timeout',
    errors: [],
    emptyPages: [],
    damagedPages: [],
    ocr: [],
  };
  const content = '[PDF 第 711 页]\nMeasured correction.\n[PDF 已截断]';
  let calls = 0;
  const read = async () => {
    calls++;
    return { title: 'Measured', content, pdf };
  };
  for (let i = 0; i < 2; i++) {
    const result = await readReportEvidence(session, source(), read);
    assert.equal(result.content, content);
    assert.equal(result.metadata.pdfPartial, true);
    assert.equal(result.metadata.pdfCoverage.partialPage, 712);
    assert.equal(result.metadata.pdfCoverage.truncated, 'timeout');
    assert.deepEqual(result.metadata.pdfCoverage.unscannedPages, {
      from: 713,
      to: 900,
    });
  }
  assert.equal(calls, 1);
});
