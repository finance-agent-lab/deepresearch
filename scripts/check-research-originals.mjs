// Explicit network regression, separate from the offline suite. Download two
// public filings via the production transport, never configure a model or OCR.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  readReportEvidence,
  rereadEvidence,
  clearOriginals,
} from '../apps/web/src/lib/agents/search/researcher/actions/search/originals.ts';
import { financialCells } from '../apps/web/src/lib/agents/search/financialTables.ts';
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

const cases = [
  {
    url: 'https://static.cninfo.com.cn/finalpage/2026-04-23/1225154070.PDF',
    title: '圆通速递',
    initial: '圆通速递 2025 股东大会 证券代码 董事会',
    followup:
      '圆通速递2025 年度报告摘要 经营活动产生的现金流量净额 扣非归母净利润',
    needle: '784,987.19',
    cells: 44,
    page: 10,
  },
  {
    url: 'https://disc.static.szse.cn/disc/disk03/finalpage/2026-03-31/e18bb9e6-0c87-4dde-a06a-7fadd140d2da.PDF',
    title: '顺丰控股',
    initial: '顺丰控股 年度审计 审计责任',
    followup:
      '顺丰控股 2025年分部信息 速运及大件分部 对外交易收入 分部间交易收入 净利润',
    needle: '217,553,282',
    cells: 12,
    page: 142,
  },
];
for (const { url, title, initial, followup, needle, cells, page } of cases) {
  // With no session on the transport webVision is disabled, regardless of env.
  const raw = await Scraper.scrape(url, undefined, true);
  assert.ok(raw.title.includes(title));
  assert.equal(raw.pdf.scannedPages, raw.pdf.totalPages);
  assert.ok(!raw.pdf.truncated);
  const job = {};
  const first = await readReportEvidence(
    job,
    { metadata: { url, title, query: initial }, content: '' },
    async () => raw,
    4000,
    initial,
  );
  assert.ok(first);
  const second = rereadEvidence(job, first, followup, 8500);
  assert.ok(second);
  for (const item of [first, second]) {
    assert.equal(JSON.parse(evidenceContext([item])).content, item.content);
  }
  const physical = (s) =>
    s
      .split(/(?=^\[PDF 第 \d+ 页\]$)/m)
      .find((p) => p.includes(needle))
      ?.split('\n')[0];
  assert.equal(physical(raw.content), '[PDF 第 ' + page + ' 页]');
  assert.equal(physical(second.content), physical(raw.content));
  const checked = (item) => financialCells(item, 'audit').length;
  assert.ok(checked(second) >= cells);
  console.log({
    title,
    scanned: raw.pdf.scannedPages,
    empty: raw.pdf.emptyPages.length,
    extracted: raw.content.length,
    initial: first.content.length,
    initialHit: first.content.includes(needle),
    reread: second.content.length,
    hitPage: page,
    initialCells: checked(first),
    rereadCells: checked(second),
  });
  clearOriginals(job);
  assert.equal(rereadEvidence(job, first, followup), undefined);
}
