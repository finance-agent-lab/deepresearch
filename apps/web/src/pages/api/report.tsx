import { verifiedReport } from '@/lib/utils/reportIntegrity';
import type { NextApiRequest, NextApiResponse } from 'next';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown, { RuleType } from 'markdown-to-jsx';
import { and, eq } from 'drizzle-orm';
import db from '@/lib/db';
import { messages } from '@/lib/db/schema';
import {
  citationIndex,
  prepareAnswerMarkdown,
  sourceReference,
} from '@/lib/utils/answerMarkdown';
import { withoutFences } from '@/lib/utils/citations';
import {
  PrintBudget,
  PrintLimitError,
  printColumnGroups,
} from '@/lib/utils/reportPrint';
import {
  chartDisclosure,
  parseChart,
  isTwoPeriodChart,
} from '@/components/MessageRenderer/EChart/parse';
import { options } from '@/components/MessageRenderer/EChart/engine';
import { chartTable } from '@/components/MessageRenderer/EChart/table';
import ReportMath from '@/components/MessageRenderer/ReportMath';
import { init, use as registerCharts } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import type { Chunk } from '@/lib/types';
import { chromium } from 'playwright';

registerCharts([SVGRenderer]);
export const config = {
  api: { responseLimit: false, bodyParser: { sizeLimit: '2kb' } },
};

const css = `
@page{size:A4;margin:19mm 17mm 18mm}
body{margin:0;max-width:176mm;overflow-wrap:anywhere;color:#1a2e40;font:10.5pt/1.73 "PingFang SC","Noto Sans CJK SC",sans-serif;print-color-adjust:exact;-webkit-print-color-adjust:exact}
h1,h2,h3,h4,h5,h6{text-wrap:balance;break-after:avoid;overflow-wrap:anywhere;line-height:1.42;color:#103453;margin:1.2em 0 .45em}
h1{font-size:21pt;border-top:4pt solid #123656;padding-top:10pt;margin:0 0 14pt}
h1 .topic{display:block;color:#076566;font-size:12pt;letter-spacing:.6pt;margin-bottom:5pt}
h2{font-size:15pt;border-top:1pt solid #135578;padding-top:8pt}
h3{font-size:13pt;color:#076566}
h4{font-size:11.5pt}
p,li{orphans:3;widows:3;break-inside:avoid;margin:0 0 8pt;text-align:left;overflow-wrap:anywhere}
body>div>p:has(+p:last-child),body>div>p:has(+p+p:last-child){break-after:avoid}
strong{color:#102e4a}
a{color:#086979;text-decoration:none}
figure{break-inside:avoid;margin:10pt 0 5pt;padding:9pt 11pt 6pt;border:1px solid #cadbe4;border-top:2pt solid #137974;background:#f8fbfc}
figcaption{font-size:11pt;font-weight:600;color:#123656}
figure svg{width:94%;height:auto;display:block;margin:auto}
small{display:block;font-size:8.5pt;color:#476176}
sup{font:8pt/0 sans-serif;white-space:nowrap}
table{border-collapse:collapse;table-layout:fixed;width:100%;font-size:9pt;margin:10pt 0;font-variant-numeric:tabular-nums}
table.banded :is(td,th):first-child{width:8mm}
caption{text-align:left;color:#184664;font-weight:600;break-after:avoid}
thead{display:table-header-group}
th,td{text-align:left;padding:5pt;border-bottom:1px solid #cddce5;overflow-wrap:anywhere;vertical-align:top}
th{color:white;background:#184664}
td a{overflow-wrap:anywhere}
tr{break-inside:avoid}tr:nth-child(even){background:#eef5f7}
math{font-size:1.12em}
[data-report-math]{display:inline-block;max-width:100%;vertical-align:middle}
[data-report-math="block"]{display:block}
pre,code{white-space:pre-wrap;overflow-wrap:anywhere}
.check{color:#974d0d}
.references p{font-size:9pt;line-height:1.4;border-bottom:1px solid #dce6ea;padding-bottom:4pt;margin:0 0 5pt}
.references a{font-size:8pt}
.references.long{break-before:page}
.references .observation{color:#075f61;background:#edf6f5;padding:4pt;margin:3pt 0}
.cover{break-after:page;border-top:6pt solid #123656;padding-top:36mm}
.cover h2:first-child{font-size:12pt;border:0;margin:0 0 1em;color:#076566}
.cover h1,.cover:not(:has(h1)) p:first-of-type{font-size:25pt;border-top:0;text-wrap:balance;line-height:1.5;text-align:left;border-bottom:2px solid #128477;padding-bottom:14mm;margin-bottom:14mm}
.cover p{line-height:2;color:#344d64}
.cover p:first-of-type strong:first-child:not(:last-child){color:#0c756f;font-size:18pt;letter-spacing:2pt}
.cover p:first-of-type strong:last-child{letter-spacing:.3pt}
.cover p:not(:first-of-type){line-height:2.3}

`;

function printTable(
  header: React.ReactNode[],
  rows: React.ReactNode[][],
  caption = '',
  align: ('left' | 'center' | 'right')[] = [],
) {
  const width = rows.reduce((n, row) => Math.max(n, row.length), header.length);
  const groups = printColumnGroups(width);
  const banded = groups.length > 1;
  return groups.map((columns, i) => (
    <table key={i} className={banded ? 'banded' : undefined}>
      {(caption || banded) && (
        <caption>
          {caption}
          {banded && `第 ${i + 1} / ${groups.length} 组列（按序号对应各行）`}
        </caption>
      )}
      <thead>
        <tr>
          {banded && <th scope="col">序号</th>}
          {columns.map((c) => (
            <th key={c} scope="col" style={{ textAlign: align[c] }}>
              {header[c]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>
            {banded && <td>{r + 1}</td>}
            {columns.map((c) => (
              <td key={c} style={{ textAlign: align[c] }}>
                {row[c] === null ? '—' : row[c]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ));
}

class PrintChartError extends Error {}

function chart(
  code: string,
  sources: Chunk[],
  index: number,
  remember: (id: number, pages?: number[]) => void,
  budget: PrintBudget,
) {
  const parsed = parseChart(code, sources);
  if (!parsed.data) throw new PrintChartError(parsed.error);
  const data = parsed.data;
  const refs = [...new Set(data.sourceIndices)];
  const { columns, rows } = chartTable(data);
  budget.reserve((columns.length + 1) * (rows.length + 1));
  const instance = init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    width: 780,
    height: isTwoPeriodChart(data) ? 134 : 340,
  });
  try {
    instance.setOption({
      ...options(data, false, false, true),
      animation: false,
    });
    const svg = instance.renderToSVGString();
    budget.reserve(svg.split('<').length);
    refs.forEach((id) => remember(id, parsed.pages?.get(id)));
    return (
      <React.Fragment key={index}>
        <figure>
          <figcaption>
            图 {index}　{data.title?.text || data.series[0].name}
          </figcaption>
          <div dangerouslySetInnerHTML={{ __html: svg }} />
          <small>
            {chartDisclosure(data, parsed.scenario)}{' '}
            {refs.flatMap((id) => {
              const pages = parsed.pages?.get(id) ?? [undefined];
              return pages.map((page) => {
                const ref = sourceReference(sources[id - 1], page);
                return (
                  <a
                    key={`${id}-${page}`}
                    href={ref && (ref.href || '#source-' + id)}
                  >
                    [{id}] {ref?.kind || '来源待核'}
                    {page && ` 第 ${page} 页`}　
                  </a>
                );
              });
            })}
          </small>
        </figure>
        {printTable(columns, rows, `图 ${index} 数据`)}
      </React.Fragment>
    );
  } finally {
    instance.dispose();
  }
}

function report(raw: string, sources: Chunk[]) {
  const budget = new PrintBudget(raw);
  const { markdown } = prepareAnswerMarkdown(raw, sources, false, 'pdf');
  const cover = /^\s*#{1,3}[ \t]+封面页[ \t]*(?:\n|$)/.test(markdown);
  let number = 0;
  const { remember, references } = citationIndex();
  function render(text: string) {
    return renderToStaticMarkup(
      <Markdown
        options={{
          forceWrapper: true,
          overrides: {
            h1: {
              component: ({ children, id }) => {
                // Keep formatted titles and custom cover pages intact.
                const content = React.Children.toArray(children);
                const parts =
                  !cover &&
                  content.length === 1 &&
                  typeof content[0] === 'string'
                    ? content[0].match(/^([^：]{4,22}：)(.{8,})$/u)
                    : null;
                return (
                  <h1 id={id}>
                    {parts ? (
                      <>
                        <span className="topic">{parts[1]}</span>
                        {parts[2]}
                      </>
                    ) : (
                      children
                    )}
                  </h1>
                );
              },
            },
            reportmath: { component: ReportMath },
            citation: {
              component: ({ sourceid, page, multipage }) => {
                const id = Number(sourceid);
                const ref = sourceReference(
                  sources[id - 1],
                  page === undefined ? undefined : Number(page),
                );
                if (!ref) return <sup className="check">[{id} 来源待核]</sup>;
                remember(id, ref.page ? [ref.page] : []);
                return (
                  <sup>
                    <a href={ref.href || '#source-' + id}>
                      [{id}
                      {multipage === 'yes' && ref.page && ' p.' + ref.page}
                      {ref.kind === '搜索摘要' && ' 摘要'}]
                    </a>
                  </sup>
                );
              },
            },
            img: {
              component: ({ alt }) => (
                <span className="check">
                  {alt ? '图片说明　' + alt : '图片未嵌入'}
                </span>
              ),
            },
          },
          renderRule(next, node, renderChildren, state) {
            budget.reserve(1);
            if (node.type === RuleType.table) {
              const width = node.cells.reduce(
                (n, row) => Math.max(n, row.length),
                node.header.length,
              );
              if (width <= 7) return next();
              budget.reserve((width + 1) * (node.cells.length + 1));
              return (
                <React.Fragment key={state.key}>
                  {printTable(
                    node.header.map((cell) => renderChildren(cell, state)),
                    node.cells.map((row) =>
                      row.map((cell) => renderChildren(cell, state)),
                    ),
                    '',
                    node.align,
                  )}
                </React.Fragment>
              );
            }
            if (node.type === RuleType.codeBlock && node.lang === 'echart') {
              number++;
              return chart(node.text, sources, number, remember, budget);
            }
            return next();
          },
        }}
      >
        {text}
      </Markdown>,
    );
  }
  // Heading examples inside code must not split a fence across two renders.
  const split = cover
    ? withoutFences(markdown).search(/^ {0,3}#{1,3}[ \t]+执行摘要/m)
    : -1;
  const article =
    split > 0
      ? '<section class="cover">' +
        render(markdown.slice(0, split)) +
        '</section>' +
        render(markdown.slice(split))
      : render(markdown);
  // Keep original IDs even if only a sparse subset of search results was cited.
  const rows = references(sources);
  const appendix = rows.length
    ? renderToStaticMarkup(
        <section
          className={rows.length >= 12 ? 'references long' : 'references'}
        >
          <h2>正文及图表引用资料</h2>
          {rows.map(({ id, ref, additionalPages }) => {
            return (
              <p key={id} id={'source-' + id}>
                <strong>
                  [{id}] {ref?.title || '来源待核'}
                </strong>
                <small>{ref?.detail}</small>

                {ref?.href && <a href={ref.href}>{ref.href}</a>}
                {additionalPages.length > 0 && (
                  <small>
                    {additionalPages.map((location, i) => (
                      <a key={i} href={location?.href}>
                        第 {location?.page} 页　
                      </a>
                    ))}
                  </small>
                )}
              </p>
            );
          })}
        </section>,
      )
    : '';
  const html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><style>' +
    css +
    '</style><body>' +
    article +
    appendix +
    '</body></html>';
  budget.checkOutput(html);
  return html;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== 'POST') return res.status(405).end();
  const { chatId, messageId } = req.body ?? {};
  if (typeof chatId !== 'string' || typeof messageId !== 'string')
    return res.status(400).end();
  const item = await db.query.messages.findFirst({
    where: and(
      eq(messages.chatId, chatId),
      eq(messages.messageId, messageId),
      eq(messages.status, 'completed'),
    ),
  });
  if (!item) return res.status(404).end();
  const checked = verifiedReport(item.responseBlocks ?? []);
  if (!checked) return res.status(422).end();
  const { text, sources, review } = checked;
  if (req.body.digest !== undefined && req.body.digest !== review.digest)
    return res.status(422).end();
  let html: string;
  try {
    html = report(text, sources);
  } catch (error) {
    if (error instanceof PrintLimitError) return res.status(413).end();
    if (error instanceof PrintChartError)
      return res.status(422).json({ code: 'INVALID_CHART' });
    throw error;
  }
  const browser = await chromium.launch({ channel: 'chromium-headless-shell' });
  try {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      offline: true,
    });
    await page.route('**/*', (route) => route.abort());
    await page.emulateMedia({ media: 'print' });
    await page.setContent(html, { waitUntil: 'load' });
    if (html.includes(' data-report-math=')) {
      // Paper cannot scroll horizontally. Measure at the A4 content width,
      // including individual table cells, before printing. Use the complete
      // original TeX annotation for expressions larger than a printable box.
      await page.evaluate(async () => {
        await document.fonts.ready;
        const formulas =
          document.querySelectorAll<HTMLElement>('[data-report-math]');
        const oversize = Array.from(formulas).filter(
          (node) =>
            node.scrollWidth > node.clientWidth ||
            node.scrollHeight > (260 * 96) / 25.4,
        );
        for (const node of oversize) {
          const tex = node.querySelector(
            'annotation[encoding="application/x-tex"]',
          );
          if (!tex?.textContent) throw new Error('Missing formula source');
          const code = document.createElement('code');
          code.textContent = tex.textContent;
          node.replaceWith(code);
        }
      });
    }
    const pdf = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="width:100%;text-align:right;margin-right:17mm;color:#587084;font-size:9px"><span class="pageNumber"></span>　/　<span class="totalPages"></span></div>',
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="report.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  } finally {
    await browser.close();
  }
}
