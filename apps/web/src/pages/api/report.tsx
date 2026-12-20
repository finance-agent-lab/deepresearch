import type { NextApiRequest, NextApiResponse } from 'next';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown, { RuleType } from 'markdown-to-jsx';
import { and, eq } from 'drizzle-orm';
import db from '@/lib/db';
import { messages } from '@/lib/db/schema';
import { citedStatistics } from '@/lib/utils/reportMarkdown';
import {
  citationIndex,
  prepareAnswerMarkdown,
  sourceReference,
} from '@/lib/utils/answerMarkdown';
import {
  chartDisclosure,
  parseChart,
  comparison,
} from '@/components/MessageRenderer/EChart/parse';
import { options } from '@/components/MessageRenderer/EChart/engine';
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
body{margin:0;color:#1a2e40;font:10.5pt/1.73 "PingFang SC","Noto Sans CJK SC",sans-serif;print-color-adjust:exact;-webkit-print-color-adjust:exact}
h1,h2,h3,h4,h5{text-wrap:balance;break-after:avoid;line-height:1.42;color:#103453;margin:1.2em 0 .45em}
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
table{border-collapse:collapse;width:100%;font-size:9pt;margin:10pt 0;font-variant-numeric:tabular-nums}
thead{display:table-header-group}
th,td{text-align:left;padding:5pt;border-bottom:1px solid #cddce5;overflow-wrap:break-word;vertical-align:top}
th{color:white;background:#184664}
td a{overflow-wrap:anywhere}
tr{break-inside:avoid}tr:nth-child(even){background:#eef5f7}
math{font-size:1.12em}
pre{white-space:pre-wrap}
.check{color:#974d0d}
.references p{font-size:9pt;line-height:1.4;border-bottom:1px solid #dce6ea;padding-bottom:4pt;margin:0 0 5pt}
.references a{font-size:8pt}
.references.long{break-before:page}
.references .observation{color:#075f61;background:#edf6f5;padding:4pt;margin:3pt 0}
.cover{break-after:page;border-top:6pt solid #123656;padding-top:36mm}
.cover h2{display:none}
.cover h1,.cover:not(:has(h1)) p:first-of-type{font-size:25pt;border-top:0;text-wrap:balance;line-height:1.5;text-align:left;border-bottom:2px solid #128477;padding-bottom:14mm;margin-bottom:14mm}
.cover p{line-height:2;color:#344d64}
.cover p:first-of-type strong:first-child:not(:last-child){color:#0c756f;font-size:18pt;letter-spacing:2pt}
.cover p:first-of-type strong:last-child{letter-spacing:.3pt}
.cover p:not(:first-of-type){line-height:2.3}

`;

function chart(
  code: string,
  sources: Chunk[],
  index: number,
  remember: (id: number) => void,
) {
  const parsed = parseChart(code, sources);
  if (!parsed.data)
    return (
      <p className="check">
        图 {index} 未展示　{parsed.error}
      </p>
    );
  const data = parsed.data;
  const refs = [...new Set(data.sourceIndices)];
  const instance = init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    width: 780,
    height: comparison(data) ? 134 : 340,
  });
  try {
    instance.setOption({
      ...options(data, false, false, true),
      animation: false,
    });
    const svg = instance.renderToSVGString();
    refs.forEach((id) => remember(id));
    return (
      <figure key={index}>
        <figcaption>
          图 {index}　{data.title?.text || data.series[0].name}
        </figcaption>
        {comparison(data) && <small>{comparison(data)}</small>}
        <div dangerouslySetInnerHTML={{ __html: svg }} />
        <small>
          {chartDisclosure(data, parsed.scenario)}{' '}
          {refs.map((id) => {
            const ref = sourceReference(sources[id - 1]);
            return (
              <a key={id} href={ref && (ref.href || '#source-' + id)}>
                [{id}] {ref?.kind || '来源待核'}　
              </a>
            );
          })}
        </small>
      </figure>
    );
  } finally {
    instance.dispose();
  }
}

function report(raw: string, sources: Chunk[], query: string) {
  // Only the selected answer is rendered. Exclude thinking and untrusted raw HTML.
  const clean = raw
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .replace(/<(?=[a-zA-Z!/])(?!https?:\/\/[^<>\s]+>)/gi, '&lt;')
    .trim();
  const cover = /^#{1,3}\s*封面页\s*(?:\n|$)/.test(clean);
  const { markdown } = prepareAnswerMarkdown(clean, sources, false, query);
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
            details: { component: 'div' },
            summary: { component: () => null },
            img: { component: () => null },
          },
          renderRule(next, node) {
            if (node.type === RuleType.codeBlock && node.lang === 'echart') {
              number++;
              try {
                return chart(node.text, sources, number, remember);
              } catch {
                return (
                  <p className="check">
                    图 {number} 渲染失败，请在对话中查看原始数据。
                  </p>
                );
              }
            }
            return next();
          },
        }}
      >
        {text}
      </Markdown>,
    );
  }
  const split = markdown.search(/^#{1,3}\s*执行摘要/m);
  const article =
    cover && split > 0
      ? '<section class="cover">' +
        render(
          markdown
            .slice(0, split)
            .replace(
              /^\*\*《([^：\n]{2,10})：([^》\n]{5,19})》\*\*[ \t]*$/m,
              '**$1**  \n**$2**',
            ),
        ) +
        '</section>' +
        render(markdown.slice(split))
      : render(markdown);
  // Keep original IDs even if only a sparse subset of search results was cited.
  const rows = references(sources);
  const stats = citedStatistics(clean, sources);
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
                {Array.from(stats.get(id) ?? [], (line) => (
                  <small className="observation" key={line}>
                    {line}
                  </small>
                ))}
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
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';style-src \'unsafe-inline\'"><style>' +
    css +
    '</style><body>' +
    article +
    appendix +
    '</body></html>'
  );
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
  const blocks = item.responseBlocks ?? [];
  const text = blocks
    .flatMap((b) => (b.type === 'text' ? [b.data] : []))
    .join('\n\n');
  const sources = blocks.flatMap((b) => (b.type === 'source' ? b.data : []));
  if (!text.trim()) return res.status(422).end();
  if (text.length > 500000) return res.status(413).end();
  const html = report(text, sources, item.query);
  const browser = await chromium.launch({ channel: 'chromium-headless-shell' });
  try {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      offline: true,
    });
    await page.route('**/*', (route) => route.abort());
    await page.setContent(html, { waitUntil: 'load' });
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
