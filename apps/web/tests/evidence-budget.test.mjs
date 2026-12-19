import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evidenceContext,
  selectEvidence,
} from '../src/lib/agents/search/evidence.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';
import { evidencePassages } from '../src/lib/utils/pdfEvidence.ts';

const query = '样本公司 2025年 年度报告 现金流';
const page = (n, body) => `[PDF 第 ${n} 页]\n${body}`;
const filing = (id, content, metadata = {}) => ({
  content,
  metadata: {
    query,
    title: '样本公司 2025年度报告',
    url: `https://example.org/${id}.pdf`,
    evidenceType: 'excerpt',
    ...metadata,
  },
});

test('a second budget pass keeps cash flow on the final page of all 30 filings', () => {
  const value = (id) => `经营活动产生的现金流量净额 ${id}.66 万元`;
  const cash = (id) => page(8, '单位：万元\n' + value(id));
  const sources = Array.from({ length: 30 }, (_, i) => {
    const id = i + 1;
    const full = [
      ...Array.from({ length: 6 }, (_, j) =>
        page(
          j + 1,
          '样本公司 2025年 年度报告\n' +
            `主营业务收入 ${id}.66 万元。`.repeat(36),
        ),
      ),
      page(7, '报告风险及说明。'.repeat(18)),
      cash(id),
    ].join('\n\n');
    return filing(id, selectExcerpt(full, query, 4000));
  });
  const batches = Array.from({ length: 5 }, (_, i) =>
    sources.slice(i * 6, i * 6 + 6),
  );
  const selected = selectEvidence(batches, 'quality');
  assert.equal(selected.length, sources.length);
  assert.ok(selected.reduce((n, s) => n + s.content.length, 0) <= 48000);
  const audit = createNumberAudit(selected, query, true);
  for (const [index, source] of selected.entries()) {
    const id =
      sources.findIndex((s) => s.metadata.url === source.metadata.url) + 1;
    assert.ok(source.content.includes(cash(id)));
    assert.ok(evidencePassages(source).every((p) => p.page && !p.needsReview));
    assert.deepEqual(audit(`${value(id)} [${index + 1}]（PDF 第 8 页）。`), []);
    const preview = JSON.parse(evidenceContext([source], 700)).content;
    assert.ok(preview.includes(cash(id)) && preview.length <= 700);
  }
});

test('a split row retains its same-page denomination and year header under pressure', () => {
  const row = '经营活动产生的现金流量净额   890.66   123.55';
  const header = page(8, '单位：万元\n项目   2025 年   2024 年');
  const table = header + '\n\n' + page(8, row);
  const other = page(1, query + '。'.repeat(42));
  const content = other + '\n\n' + table;
  const compact = selectExcerpt(content, query, 120);
  assert.equal(compact, table);
  const audit = createNumberAudit([filing(1, compact)], query, true);
  assert.deepEqual(
    audit('2025年经营现金流890.66万元 [1]（PDF 第 8 页）。'),
    [],
  );
  assert.ok(audit('2025年经营现金流890.66元 [1]（PDF 第 8 页）。').length);
  const nextPage = page(9, row);
  assert.equal(selectExcerpt(header + '\n\n' + nextPage, query, 60), nextPage);
});

test('the original annual revenue panel survives a wrapped net-assets label and two budget passes', () => {
  const question = '样本企业 300123 2025年报 分部信息 现金流量表';
  const cover = page(
    1,
    '样本企业股份有限公司 2025 年年度报告摘要\n证券代码：300123',
  );
  const panel = [
    '单位：万元',
    '2025 年末   2024 年末   本年末比上年末增减   2023 年末',
    '总资产   220,000.00   200,000.00   10.00%   180,000.00',
    '归属于上市公司股东',
    '的净资产   99,000.00   90,000.00   10.00%   85,000.00',
    '2025 年   2024 年   本年比上年增减   2023 年',
    '营业收入   125,000.00   100,000.00   25.00%   95,000.00',
  ].join('\n');
  const reconstructed =
    '表格 | 营业收入 | 2025 年：125,000.00 | 2024 年：100,000.00';
  const full = [
    cover,
    ...Array.from({ length: 10 }, (_, i) =>
      page(i + 2, '样本企业 2025 年报 业务信息\n' + '一般须知'.repeat(120)),
    ),
    page(12, panel + '\n' + reconstructed),
  ].join('\n\n');
  const first = selectExcerpt(full, question, 4000);
  const others = Array.from({ length: 11 }, (_, i) =>
    filing(i, page(1, '营业收入'.repeat(800))),
  );
  const selected = selectEvidence(
    [[...others, filing(12, first, { query: question })]],
    'speed',
  ).at(-1);
  assert.ok(selected.content.length <= 800);
  assert.ok(selected.content.includes(cover));
  assert.ok(selected.content.includes(page(12, panel)));
  const check = (content) =>
    createNumberAudit([{ ...selected, content }], question, true);
  const verify = check(selected.content);
  const claim = '2025年营业收入125000万元[1]（PDF 第 12 页）。';
  assert.deepEqual(verify(claim), []);
  assert.ok(verify(claim.replace('2025', '2024')).length);
  assert.ok(verify(claim.replace('万元', '元')).length);
  assert.ok(verify(claim.replace('第 12 页', '第 1 页')).length);
  assert.ok(check(page(12, reconstructed))(claim).length);
  assert.ok(
    check(page(12, panel.replace('的净资产', '的其他项目')))(claim).length,
  );
});

test('fallback clipping preserves review warnings and never invents a location', () => {
  const early = '前文。'.repeat(400);
  const cash = '经营活动产生的现金流量净额 739.66 万元';
  for (const warning of [
    '[OCR 待核]',
    '[视觉识别 待核]',
    '[文字层损坏 待核]',
  ]) {
    const item = filing(1, page(6, warning + '\n' + early + '\n' + cash));
    const clipped = JSON.parse(evidenceContext([item], 700));
    assert.ok(clipped.content.startsWith(page(6, warning)));
    assert.equal(clipped.pdfNeedsReview, true);
    assert.ok(!clipped.content.includes(cash));
  }
  const article = filing(2, '[网页 第 21 段]\n' + early + '\n' + cash);
  assert.ok(
    JSON.parse(evidenceContext([article], 700)).content.startsWith(
      '[网页 第 21 段]',
    ),
  );
  for (const metadata of [
    { query: '' },
    { unverified: true },
    { method: 'ocr' },
  ]) {
    const item = filing(3, page(5, early) + '\n\n' + page(8, cash), metadata);
    const clipped = JSON.parse(evidenceContext([item], 700)).content;
    assert.ok(clipped.startsWith(page(5, '前文。')) && !clipped.includes(cash));
  }
  const huge = filing(4, page(9, '营业收入' + '7'.repeat(2000)));
  const fallback = JSON.parse(evidenceContext([huge], 700)).content;
  assert.equal(fallback, page(9, '营业收入…'));
  const first = page(1, '说明'.repeat(300));
  const clippedPage = filing(5, first + '\n\n' + page(2, early), { query: '' });
  assert.equal(
    JSON.parse(evidenceContext([clippedPage], first.length + 16)).content,
    first + '…',
  );
});

test('public mirrors yield scarce slots to distinct evidence without merging records', () => {
  const prefix = page(1, '相同披露材料。'.repeat(24));
  const full = filing(1, prefix + '\n\n' + page(9, '营业收入 8.90 万元'));
  const mirror = filing(2, full.content);
  const shorter = filing(3, prefix + '\n…');
  const files = [4, 5].map((id) =>
    filing(id, full.content, {
      url: 'file_id://' + id,
      fileId: String(id),
    }),
  );
  const conflict = filing(6, full.content, { evidenceRole: 'conflict' });
  const fresh = Array.from({ length: 8 }, (_, i) =>
    filing(7 + i, page(1, '新资料 ' + i)),
  );
  const early = [full, mirror, shorter, ...files, conflict];
  const selected = selectEvidence([[...early, ...fresh]], 'speed');
  const urls = (list) => list.map((s) => s.metadata.url);
  assert.deepEqual(urls(selected), urls([full, ...files, conflict, ...fresh]));
  assert.deepEqual(urls(selectEvidence([early], 'quality')), urls(early));
});

test('a narrow investor record budget keeps a technical answer and its qualifications on their original pages', () => {
  const question = '样本股份 投资者关系活动记录 2026年7月 光刻胶 加仑 交付';
  const cover =
    '样本股份投资者关系活动记录表\n2026 年 7 月\n参与单位名称\n' +
    '投资机构与会名单\n'.repeat(54);
  const answer =
    '问   1：光刻胶进展如何？\n答：已有部分产品取得批量订单。' +
    '交付仍有条件。'.repeat(27);
  const next =
    '另有产品仍在加仑样测试，光刻胶交付取决于客户验证。' +
    '产能仍在爬坡。'.repeat(39);
  const unrelated =
    '问 2：其他业务？\n答：' + '其他投资项目目前仍在论证。'.repeat(25);
  const raw = [
    page(1, cover + '\n' + answer),
    page(2, next + '\n' + unrelated),
  ].join('\n');
  const initial = selectExcerpt(raw, question, 4000);
  const excerpt = selectExcerpt(initial, question, 800);
  assert.ok(excerpt.length <= 800);
  assert.ok(excerpt.includes(page(1, answer)));
  assert.ok(excerpt.includes(page(2, next)));
  assert.doesNotMatch(excerpt, /参与单位名称|问 2/);
  assert.match(
    selectExcerpt(initial, '样本股份 投资者关系活动记录 参与单位名称', 800),
    /参与单位名称/,
  );
});

test('a single product search term can retrieve an investor answer without promoting unverified text', () => {
  const q = '示范股份 2026年 调研纪要 光刻胶';
  const answer = '问1：光刻胶如何验证？\n答：客户仍在评估。';
  const raw = [
    page(1, '示范股份 2026年 调研纪要\n' + '会议介绍'.repeat(20)),
    page(2, answer),
    page(3, '[视觉识别 待核]\n问2：光刻胶？\n答：已验收。'),
  ].join('\n');
  assert.equal(selectExcerpt(raw, q, 60), page(2, answer));
});
