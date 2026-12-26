import { originalReader } from '../apps/web/src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../apps/web/src/lib/agents/search/reportBudget.ts';
// Explicit network regression, separate from the offline suite. Download
// public filings via the production transport, never configure a model or OCR.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  readReportEvidence,
  clearOriginals,
} from '../apps/web/src/lib/agents/search/researcher/actions/search/originals.ts';
import { evidenceContext } from '../apps/web/src/lib/agents/search/evidence.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/lib/scraper.ts')) {
      if (specifier === '@/lib/trace') return next('./trace.ts', context);
      if (specifier === './pdfSource') return next('./pdfSource.ts', context);
    }
    return next(specifier, context);
  },
});
const { default: Scraper } = await import('../apps/web/src/lib/scraper.ts');
hooks.deregister();

// Check the unabridged prompt record against the downloaded native text.
async function readAndCompare(url) {
  const raw = await Scraper.scrape(url);
  const session = {},
    budget = reportBudget('gpt-6.2-sol', '核对披露原文');
  try {
    const source = await readReportEvidence(
      session,
      { content: '', metadata: { url, title: raw.title } },
      async () => raw,
    );
    assert.equal(raw.pdf.tableRows, 0);
    assert.equal(source.content, raw.content);
    let reviewed = 0;
    let batches = 0;
    const reader = originalReader(
      {
        modelId: budget.model,
        // A deterministic receipt for this transport check only. Mark every
        // nonblank record relevant, without making a paid model request.
        generateObject({ messages }) {
          batches++;
          const records = messages[1].content.split('\n').slice(2).map(JSON.parse);
          const rows = records.map(({ index, start, end, content }) => {
            assert.equal(start, reviewed);
            assert.equal(content, raw.content.slice(start, end));
            reviewed = end;
            const quote = Array.from(content.trim()).slice(0, 32).join('');
            return { index, relevance: quote ? 'useful' : 'unrelated', quote };
          });
          return {
            reviewed: rows,
            priority: rows.filter((r) => r.quote).map((r) => r.index),
          };
        },
      },
      budget,
      '复查原文',
    );
    const selected = await reader.select([[source], [structuredClone(source)]]);
    if (batches) assert.equal(reviewed, raw.content.length);
    assert.equal(selected.length, 1);
    assert.equal(JSON.parse(evidenceContext(selected)).content, raw.content);
    assert.equal(reader.omitted(), 0);
    console.log({
      intact: true,
      characters: raw.content.length,
      batches,
      reviewed,
      records: selected.length,
    });
    return raw;
  } finally {
    clearOriginals(session);
  }
}

for (const url of [
  'https://static.cninfo.com.cn/finalpage/2026-04-23/1225154070.PDF',
  'https://disc.static.szse.cn/disc/disk03/finalpage/2026-03-31/e18bb9e6-0c87-4dde-a06a-7fadd140d2da.PDF',
  'https://static.cninfo.com.cn/finalpage/2026-04-23/1225154093.PDF',
  'https://static.cninfo.com.cn/finalpage/2025-08-28/1224593767.PDF',
  'https://static.cninfo.com.cn/finalpage/2026-08-20/1225483041.PDF',
])
  await readAndCompare(url);
