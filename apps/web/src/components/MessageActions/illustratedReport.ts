import { init } from 'echarts/core';
import type { Chunk } from '@/lib/types';
import { linkedCitation, reportMarkdown } from '@/lib/utils/reportMarkdown';
import { markdownFences } from '@/lib/utils/citations';
import { options } from '../MessageRenderer/EChart/engine';
import {
  chartDisclosure,
  isTwoPeriodChart,
  parseChart,
  type ChartData,
} from '../MessageRenderer/EChart/parse';

// Use a detached canvas and the same validated print layout as the PDF.
// Neither the active chart tab nor the phone's viewport affects the export.
function renderPNG(data: ChartData) {
  const chart = init(document.createElement('div'), undefined, {
    renderer: 'canvas',
    width: 780,
    height: isTwoPeriodChart(data) ? 134 : 340,
    devicePixelRatio: 1,
  });
  try {
    chart.setOption({ ...options(data, false, false, true), animation: false });
    return chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: '#fff',
    });
  } finally {
    chart.dispose();
  }
}

const escapeLabel = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/[\\\[\]*_`<>!|~]/g, '\\$&');

export function illustratedReport(text: string, sources: Chunk[]) {
  const definitions: string[] = [];
  function figure(block: string, code: string) {
    try {
      const { data, scenario, pages } = parseChart(code.trim(), sources);
      if (!data) return block;
      const png = renderPNG(data);
      if (!png.startsWith('data:image/png;base64,iVBOR')) return block;
      const n = definitions.length + 1;
      const id = 'vane-figure-' + n;
      const title = escapeLabel(
        data.title?.text || data.series[0].name || '图表',
      );
      const note = escapeLabel(chartDisclosure(data, scenario));
      const refs = [...new Set(data.sourceIndices)]
        .map((id) => linkedCitation(id, sources[id - 1], pages?.get(id)))
        .join('');
      definitions.push('[' + id + ']: ' + png);
      return [
        '**图 ' + n + '　' + title + '**',
        '![' + title + '][' + id + ']',
        note + (refs ? ' ' + refs : ''),
        '<details><summary>查看图表原始数据与配置</summary>',
        block,
        '</details>',
      ].join('\n\n');
    } catch {
      // Keep this chart's original data even if the canvas is unavailable.
      return block;
    }
  }
  const markdown = reportMarkdown(text, sources);
  let body = '';
  let cursor = 0;
  for (const { index, end, language, closed, body: code } of markdownFences(
    markdown,
  )) {
    if (language !== 'echart' || !closed) continue;
    body +=
      markdown.slice(cursor, index) + figure(markdown.slice(index, end), code);
    cursor = end;
  }
  body += markdown.slice(cursor);
  return definitions.length
    ? body + '\n\n' + definitions.join('\n') + '\n'
    : body;
}
