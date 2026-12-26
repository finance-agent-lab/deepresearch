import assert from 'node:assert/strict';
import test from 'node:test';
import { compiler } from 'markdown-to-jsx';
import { renderToStaticMarkup } from 'react-dom/server';
import { maskNonProse, scanCitations } from '../src/lib/utils/citations.ts';
import {
  citationIndex,
  prepareAnswerMarkdown,
  sourceReference,
} from '../src/lib/utils/answerMarkdown.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

const pdf = {
  metadata: {
    title: 'Annual [report]',
    url: 'https://sources.example/data(1).pdf?file=a+b%20c#page=2&zoom=125',
    evidenceType: 'excerpt',
  },
  content:
    '[PDF 第 2 页]\n第一期收入102亿元。\n[PDF 第 9 页]\n第二期收入108亿元。',
};
const local = {
  metadata: {
    url: 'file_id://private-id',
    fileName: '/private/folder/合同.pdf',
    page: 4,
  },
  content: '[视觉识别 待核]\n已验收',
};
const html = {
  metadata: { title: 'Statistics', url: 'https://source.example/#/stats' },
  content: '[网页 第 12 段]\nPublished figures',
};
const sources = [html, local, pdf];
const rendered = (md) => renderToStaticMarkup(compiler(md));

test('physical pages remain specific to each mention, including compact parenthesized citations', () => {
  const raw = '第一期[3](第2页)，第二期[3](PDF p. 9)。见[3]（PDF 第9页）。';
  const { markdown } = prepareAnswerMarkdown(raw, sources, false);
  assert.deepEqual(
    scanCitations(raw).map((c) => c.page),
    [2, 9, 9],
  );
  assert.match(markdown, /sourceid="3" page="2"/);
  assert.equal(markdown.match(/sourceid="3" page="9"/g).length, 2);
  assert.doesNotMatch(markdown, /https?:/);
  const ref = sourceReference(pdf, 9);
  assert.equal(ref.href, pdf.metadata.url.replace('#page=2', '#page=9'));
  assert.equal(ref.excerpt, '第二期收入108亿元。');
  assert.match(ref.detail, /摘录页 9/);
  assert.equal(sourceReference(pdf, 5), undefined);
  assert.equal(sourceReference(html).href, html.metadata.url);
  assert.match(sourceReference(html).detail, /网页 第 12 段/);

  const exported = reportMarkdown(raw, sources);
  const [body, appendix] = exported.split('## 正文及图表引用资料');
  const links = rendered(body);
  assert.deepEqual(
    [...links.matchAll(/#page=(\d+)/g)].map((m) => m[1]),
    ['2', '9', '9'],
  );
  assert.doesNotMatch(links, /href="(?:第|PDF|p\.)/);
  assert.ok(appendix.includes(ref.href) && appendix.includes(pdf.metadata.url));
  assert.equal(appendix.match(/\*\*\[3\]\*\*/g).length, 1);
  assert.doesNotMatch(appendix, /Statistics|合同/);
});

test('multi-page references include only named pages, retaining original IDs and order', () => {
  for (const locator of [
    '（PDF 第 2、9 页）',
    '（第2页、第9页）',
    ' (pp. 2–9)',
    '(PDF pages 2, 9)',
  ]) {
    const raw = '见[3]' + locator;
    const [match] = scanCitations(raw);
    assert.deepEqual(match.pages, [2, 9]);
    const md = reportMarkdown(raw, sources).split('---')[0];
    assert.match(md, /#page=2.*#page=9/);
    assert.doesNotMatch(md, /#page=3/);
  }
  const { remember, references } = citationIndex();
  remember(3, [9, 2]);
  remember(3, [9]);
  remember(1);
  const rows = references(sources);
  assert.deepEqual(
    rows.map((row) => row.id),
    [1, 3],
  );
  assert.equal(rows[1].ref.page, 9);
  assert.deepEqual(
    rows[1].additionalPages.map((r) => r.page),
    [2],
  );
});

test('attachment locations expose the basename and verification warning without a file URL', () => {
  const ref = sourceReference(local, 4);
  assert.equal(ref.title, '合同.pdf');
  assert.equal(ref.href, undefined);
  assert.match(ref.detail, /视觉识别待核.*摘录页 4/);
  const md = reportMarkdown('附件[2](p.4)。', sources);
  assert.match(md, /合同.pdf/);
  assert.doesNotMatch(md, /file_id|private|folder/);
  assert.doesNotMatch(rendered(md), /href=/);
});

test('existing links, code, math and images are never turned into nested links or evidence', () => {
  const raw = [
    '[[1]](https://original.example/r.pdf#page=9) [1](p.9.pdf)',
    '[见[1]](<https://original.example/path(1)>) ![1](chart.png)',
    '[[2]][label] [2]',
    '[1][label] `arr[1]` $x[1]$ \\(x[1]\\) \\[x[1]\\] \\[1]',
    '~~~js',
    'const a = [1,2]',
    '~~~~',
    '[label]: https://original.example/info',
    '[2]: https://original.example/second',
  ].join('\r\n');
  assert.deepEqual(scanCitations(raw), []);
  assert.equal(maskNonProse(raw).length, raw.length);
  assert.equal(reportMarkdown(raw, sources), raw);
  const { markdown } = prepareAnswerMarkdown(raw, sources, false);
  assert.doesNotMatch(markdown, /<citation /);
  assert.match(markdown, /\[\[1\]\]\(https:\/\/original.example/);
});

test('only a labeled echart fence supplies chart references', () => {
  const code = JSON.stringify({
    sourceIndices: [3],
    xAxis: { data: ['A', 'B'] },
    series: [{ type: 'bar', data: [102, 108] }],
  });
  const raw = ['~~~echart', code, '~~~~'].join('\r\n');
  for (const other of ['~~~\nechart', '~~~echarts']) {
    const ordinary = raw.replace('~~~echart', other);
    assert.equal(reportMarkdown(ordinary, sources), ordinary);
    assert.ok(
      !prepareAnswerMarkdown(ordinary, sources, false).markdown.includes(
        '```echart',
      ),
    );
  }
  const md = reportMarkdown(raw, sources);
  assert.ok(md.startsWith(raw));
  assert.match(md, /\*\*\[3\]\*\*/);
  assert.doesNotMatch(md, /Statistics|合同/);
  const { markdown } = prepareAnswerMarkdown(raw, sources, false);
  assert.ok(markdown.includes('```echart\n' + code));
});

test('literal page and file labels cannot change the physical location shown in exports', () => {
  const s = { ...local, content: '[文件 第 12 块]\n[PDF 第 88 页]\n原文。' };
  assert.equal(sourceReference(s, 88), undefined);
  const ref = sourceReference(s, 4);
  assert.equal(ref.page, 4);
  assert.ok(ref.excerpt.startsWith('[文件 第 12 块]'));
  assert.match(ref.detail, /摘录页 4/);
  assert.doesNotMatch(ref.detail, /88/);
});
