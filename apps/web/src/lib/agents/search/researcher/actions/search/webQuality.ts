import type { Chunk } from '@/lib/types';
import { pdfNeedsReview } from '../../../../../utils/pdfEvidence.ts';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
// A match on the publication date, agency, unit or name of a statistic alone
// says little about whether the requested subject occurs in the document.
const background = new Set(
  (
    '中国 国家 全国 政府 部门 统计 数据 海关 总署 统计局 行业 产业 协会 企业 公司 集团 股份 有限公司 ' +
    '主要 规模 以上 工业 生产 制造 商品 产品 进出口 出口 进口 金额 数量 产量 销量 销售 收入 年度 季度 月份 增长 同比 环比 ' +
    '信息 趋势 分析 报告 研究 年报 财报 全文 公告 发布 情况 资料 来源 最新 对比 市场 官方 ' +
    'the and of for by from in on to or as is a statistics national government department agency bureau ' +
    'industrial output production product products category categories volume quantity sales annual monthly quarterly data report official release table ' +
    'figures unit value total exports imports trends market research study review analysis latest pdf'
  ).split(' '),
);

export function topicWords(query: string) {
  const words = new Set<string>();
  const clean = query
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\b(?:site|filetype|intitle|inurl):\S+/g, ' ')
    .replace(/人民币|美元|(?:[千万亿]+[块个台吨元件辆])/g, ' ');
  for (const { isWordLike, segment } of segmenter.segment(
    clean.slice(0, 1200),
  )) {
    if (
      isWordLike &&
      segment.length > 1 &&
      !background.has(segment) &&
      /\p{L}/u.test(segment)
    )
      words.add(segment);
  }
  // Word segmentation may split an issuer or an uncommon product into
  // individual characters. Keep those uninterrupted phrases searchable.
  for (const [term] of clean.slice(0, 1200).matchAll(/\p{Script=Han}{2,}/gu)) {
    const units = [...segmenter.segment(term)];
    for (let n = 1; n < units.length; n++) {
      const pair = units[n - 1].segment + units[n].segment;
      if (pair.length === 2 && !background.has(pair)) words.add(pair);
    }
  }
  return [...words];
}

export function authority(url: string) {
  return /(?:^|\.)(?:gov(?:\.[a-z]{2})?|gouv\.fr|go\.jp|europa\.eu|cninfo\.com\.cn|sse\.com\.cn|szse\.cn|bse\.cn|hkexnews\.hk)$/i.test(
    new URL(url).hostname,
  );
}

const commentary = /解读|点评|研报|预警|commentary|analysis|opinion/i;
const statistic =
  /统计|产量|增加值|增长|指数|进出口|量值|金额|销售额|同比|\b(?:output|statistics|indicators?|exports?|imports?|production|survey|census|data|tables?)\b/i;

// These are reading priorities, not proof. A release may contain the requested
// data row even though neither the title nor the search snippet names it.
export function statisticalRelease(metadata: Chunk['metadata']) {
  const { title, url, query } = metadata;
  return (
    authority(url) &&
    statistic.test(query ?? '') &&
    statistic.test(title) &&
    /\d|数据表|tables?\b/i.test(title) &&
    !commentary.test(title)
  );
}

// Monthly production release titles often include “增加值” and “累计”.
// Their word fragments are indicators, not the product to select in the grid.
function productionTopics(query: string) {
  return topicWords(
    query.replace(/增加值|(?:本月止)?累计|同比增速|相关数据|附表|表格/g, ' '),
  );
}

// Broad publication searches may omit the product in the preceding targeted
// query. Use that subject only for local excerpt ranking, never for a new
// provider request or as evidence of the row's units or observation period.
export function statisticalReadingQuery(
  metadata: Chunk['metadata'],
  prior: string[],
) {
  const query = metadata.query ?? '';
  if (!statisticalRelease(metadata) || productionTopics(query).length)
    return query;
  const period = query.match(/(?:19|20)\d{2}年\s*\d{1,2}月/);
  if (!period || !/产量/.test(query)) return query;
  const month = period[0].replace(/\s/g, '');
  for (let i = prior.length - 1; i >= 0; i--) {
    const search = prior[i];
    if (
      /产量/.test(search) &&
      search.replace(/\s/g, '').includes(month) &&
      productionTopics(search).length
    )
      return query + ' ' + search;
  }
  return query;
}

// A list of publication dates is useful for navigation, but the requested
// dated document deserves a reading slot before the archive or a call for data.
export function publicationHint({ metadata, content }: Chunk) {
  const { query = '', title } = metadata;
  if (/目录|归档|索引|申报|报送|征集|archive|submission/i.test(query)) return 0;
  const requested = query.match(
    /统计公报|统计年鉴|统计月报|statistical bulletin|statistical yearbook/i,
  )?.[0];
  if (
    requested &&
    /如何|方法|解读|methodology|explainer/i.test(title) &&
    !/如何|方法|解读|methodology|explainer/i.test(query)
  )
    return -0.12;
  if (
    /关于.{0,30}(?:报送|申报|征集).{0,120}通知|call for (?:submissions|proposals)/i.test(
      title,
    )
  )
    return -0.32;
  if (!/(?:19|20)\d\d/.test(title)) {
    if (
      /^(?:数据|数据发布|国家数据|统计快讯|statistics|data|home)(?:\s*[-|]|$)/i.test(
        title,
      )
    )
      return -0.17;
    if (
      /公报|年报|归档|目录|索引|bulletins?|reports?|archives?/i.test(title) &&
      new Set(content.match(/\b(?:19|20)\d{2}\b/g)).size >= 3
    )
      return -0.35;
    return 0;
  }
  if (
    requested &&
    statisticalRelease(metadata) &&
    title.toLowerCase().includes(requested.toLowerCase())
  )
    return 0.18;
  return 0;
}

export function storyTitle(title: string) {
  const plain = title
    .normalize('NFKC')
    .toLowerCase()
    .split(/\s*(?:\|| _ | - )/)[0]
    .replace(/\s+/g, '');
  return plain.length >= 16 ? plain : '';
}

function webBody(source: Chunk) {
  const m = source.metadata;
  if (
    typeof m.query !== 'string' ||
    !m.query ||
    m.fileId ||
    m.evidenceRole ||
    m.unverified ||
    m.method === 'vision' ||
    source.content.includes('[PDF 第 ') ||
    pdfNeedsReview(source.content)
  )
    return;
  return source.content.replace(/^\[网页 第 \d+ 段\]$/gm, '').trim();
}

// Do not infer corroboration from two hosts publishing the same dispatch.
// Ignore publisher-specific boilerplate, but retain independent analysis and
// revisions (including a one-digit difference) on the very same headline.
function dispatch(source: Chunk) {
  const body = webBody(source);
  if (!body) return;
  const title = storyTitle(source.metadata.title ?? '');
  const lines = body
    .split(
      /\n(?:免责声明|特别声明|资讯编辑|版权声明|【本文结束】|责任编辑[:：]|disclaimer\b|copyright\b)/i,
    )[0]
    .split('\n')
    .map((s) => s.replace(/\s+/g, ''))
    .filter(Boolean);
  const heading = title
    ? lines.findIndex((s) => s.normalize('NFKC').toLowerCase() === title)
    : -1;
  const start = lines.findIndex(
    (s, i) =>
      i > heading &&
      !/^(?:(?:19|20)\d\d[-/]\d\d?[-/]\d\d?)?.{0,11}(?:作者|出版时间|编辑|出处)[:：]/.test(
        s,
      ) &&
      (s.length > 24 || /[。！？%％]/.test(s)),
  );
  if (start < 0) return;
  const text = lines.slice(start).join('\n');
  if (text.length < 60) return;
  return { text, title };
}

export function createDispatchFilter() {
  const seen = new Map<string, Set<string>>();
  return (source: Chunk) => {
    const article = dispatch(source);
    if (!article) return false;
    const { title, text } = article;
    const titles = seen.get(text) ?? new Set<string>();
    if (titles.size && (text.length >= 200 || (title && titles.has(title))))
      return true;
    titles.add(title);
    seen.set(text, titles);
    return false;
  };
}

// Search portals often return the catalogue rather than a document. Preserve
// it when the catalogue or disclosure dates are themselves the subject.
function publicationIndex(lines: string[], query: string, title: string) {
  if (
    /目录|索引|清单|列表|归档|下载|附件|(?:发布|披露|公告)(?:时间|日期)/.test(
      query,
    )
  )
    return false;
  if (
    lines.some((s) => /^(?:附件下载|下载附件|附件)[：:]?$/.test(s)) &&
    lines.some((s) => /\.(?:xlsx?|csv|docx?|pdf)$/i.test(s)) &&
    lines.every(
      (s) =>
        /^(?:您?所在(?:的)?位置[：:]?|首页|数据发布|统计数据|字号|大|中|小|分享|附件下载|下载附件|附件[：:]?|\d{4}[-/]\d{1,2}[-/]\d{1,2})$/.test(
          s,
        ) ||
        /\.(?:xlsx?|csv|docx?|pdf)$/i.test(s) ||
        title.includes(s),
    )
  )
    return true;

  // Some quote portals concatenate dated links into one long line after
  // the navigation. A real filing can share the same surrounding menus.
  const main = lines
    .join('\n')
    .split(/\n(?:copyright\b|版权所有)/i, 1)[0]
    .replace(/\d{4}-\d{1,2}-\d{1,2}/g, '');
  const titles = main.match(
    /(?:19|20)\d{2}\s*年(?:半?年度|中期|第?[一二三四1234]季度)报告|统计年鉴\s*[-—]?\s*(?:19|20)\d{2}/g,
  );
  return (
    !!titles &&
    new Set(titles).size >= 3 &&
    !/[。！？]|\d\s*(?:[%％万亿吨元台件]|[,.]\d)|\|\s*[+−-]?\d|(?:^|\s)[+−-]?\d+(?:\s|$)/.test(
      main,
    )
  );
}

const procurement = /采购|招标|中标|投标|验收/;
const procurementTerms =
  /^(?:采购|招标|中标|投标|验收|重复|国产|设备|合同|项目|成交|供应商|结果|交付|评审|履约)$/;

export function unusablePage(source: Chunk) {
  const body =
    webBody(source) ??
    (!source.metadata.query &&
    /^https?:/.test(source.metadata.url) &&
    !source.metadata.fileId &&
    !source.content.includes('[PDF 第 ') &&
    source.metadata.evidenceType === 'excerpt'
      ? source.content.replace(/^\[网页 第 \d+ 段\]$/gm, '').trim()
      : '');
  if (!body) return;
  if (
    body.length < 320 &&
    /^(?:此网页使用了框架[，,]但)?(?:您的)?浏览器不支持框架[。.]?$/i.test(
      body.replace(/<[^>]+>/g, '').trim(),
    )
  )
    return 'template';
  // A blocked response can carry the document URL and a successful HTTP
  // status. An access notice is not the rule it was requested for.
  if (
    /\brequest access\b/i.test(source.metadata.title ?? '') &&
    /(?:automated scraping|programmatic access to these sites)/i.test(body) &&
    /your request has been flagged|limited to access to our.{0,20}developer APIs/i.test(
      body.replace(/\s+/g, ' '),
    )
  )
    return 'template';
  // Some portals return a JSON challenge with HTTP 200. The encoded payload
  // can span multiple excerpt blocks and be cut off before the closing brace.
  if (
    /^\{\s*"l1"\s*:\s*"var\s+arg1\s*=/.test(body) &&
    /\}\s*\{\s*"_waf_\w+"\s*:\s*"[a-z0-9/+=_\s",:}-]+$/i.test(body)
  )
    return 'template';
  const lines = body.split(/\n(?:免责声明|disclaimer\b)/i, 1)[0].split(/\n+/);
  if (
    lines.length <= 4 &&
    lines.some((line) =>
      /禁用.{0,4}javascript|请.{0,5}启用.{0,4}javascript|javascript (?:is )?(?:disabled|required)|enable javascript/i.test(
        line,
      ),
    ) &&
    lines.every(
      (line) =>
        /javascript/i.test(line) ||
        (source.metadata.title ?? '')
          .normalize('NFKC')
          .replace(/\s/g, '')
          .includes(line.normalize('NFKC').replace(/\s/g, '')),
    )
  )
    return 'template';
  if (
    (body.match(/\{\{[^{}]{1,320}\}\}/g) ?? []).length >= 4 &&
    !lines.some((line) => line.length > 80 && !line.includes('{{'))
  )
    return 'template';
  if (!source.metadata.query) return;
  const query = source.metadata.query;
  if (publicationIndex(lines, query, source.metadata.title ?? ''))
    return 'navigation';
  // An agency's public enquiry archive may repeat each question several
  // times and omit the responses entirely. Do not treat it as an answer.
  const questions = lines.filter((s) => /[？?]/.test(s));
  const dated = /^\d{4}-\d{1,2}-\d{1,2}$/;
  if (
    questions.length >= 3 &&
    questions.length > new Set(questions).size &&
    lines.filter((s) => dated.test(s)).length >= 2 &&
    !/留言|提问|咨询|反馈|舆情|讨论|投诉/.test(query) &&
    !/(?:答复|答|回复|回应)(?:内容)?\s*[：:]|感谢您|您好，/.test(body) &&
    (lines.every((s) => dated.test(s) || /[？?]/.test(s)) ||
      (/历史留言/.test(body) && /留言查询/.test(body)))
  )
    return 'unanswered';
  // Some catalogues render only a copyright block. Company lookup sites
  // can instead contain hundreds of characters of app, licence and contact
  // boilerplate. Retain even a short data statement, table or actual answer.
  const controls = body.match(
    /版权所有|网站地图|服务条款|网安备|网站标识码|ICP备|隐私政策|用户协议|客服电话|关于我们|联系我们|扫码下载|在线咨询|all rights reserved|privacy policy|terms of use|site map|contact us/gi,
  );
  if (
    controls &&
    new Set(controls).size >= 3 &&
    !/联系方式|服务条款|隐私政策|网站地图|客服电话|privacy policy|site map|contact details/i.test(
      query,
    ) &&
    !lines.some(
      (line) =>
        /[。！？]|[a-z]{2,}[.!?](?:\s|$)|\d\s*(?:[%％万亿吨元台件]|\|\s*[+−-]?\d)/i.test(
          line,
        ) ||
        (line.length > 90 &&
          !/[@©]|客服|网安备|ICP备|版权所有|copyright/i.test(line)),
    )
  )
    return 'navigation';
  if (
    /^(?:请问谁|谁知道|有谁知道|求助[:：])/i.test(
      source.metadata.title ?? '',
    ) &&
    !/提问|反馈|舆情|讨论|论坛|投诉/.test(query) &&
    !body
      .split(/\n(?:郑重声明|免责声明)/, 1)[0]
      .split('\n')
      .some(
        (line) =>
          line.length >= 12 &&
          !/^[\d :./-]+$|首页\s*>/.test(line) &&
          !source.metadata.title.includes(line.trim()),
      )
  )
    return 'unanswered';
  if (
    lines.length >= 15 &&
    lines.filter((line) => line.trim().length <= 14).length >
      lines.length * 0.7 &&
    /首页|网站地图|联系我们|登录|导航|sign in|log in|site map|contact us/i.test(
      body,
    ) &&
    !lines.some((line) => line.length >= 65 || /\d\s*\|\s*[+−-]?\d/.test(line))
  )
    return 'navigation';

  // Only discard same-language misses. A translated source may have no
  // literal strings in common with the query. Never veto an explicit URL,
  // uploaded file, or transcript with this lexical signal.
  let words = topicWords(query);
  // Procurement procedures are shared across unrelated industries. Require
  // a subject match if a search names both an object and a procedure.
  if (
    procurement.test(query) &&
    procurement.test(source.metadata.title ?? '') &&
    !/流程|政策|标准|规则|法规|管理|规定|审批|案例|办法|认定/.test(query)
  ) {
    const subjects = words.filter((w) => !procurementTerms.test(w));
    if (subjects.length) words = subjects;
  }
  const text = (source.metadata.title + '\n' + body)
    .normalize('NFKC')
    .toLowerCase();
  if (!words.length || words.some((w) => text.includes(w))) return;
  const han = /\p{Script=Han}/u;
  if (
    (words.every((w) => han.test(w)) && han.test(body)) ||
    (words.every((w) => /^[a-z]{3,}$/.test(w)) &&
      !han.test(body) &&
      /\b(?:of|the|and|for|is|in)\b/i.test(body))
  )
    return 'off_topic';
}

// Some publishers flatten an entire monthly release into one paragraph.
// Recover only a self-contained production grid with the printed month,
// cumulative interval and two matching pairs of column labels. Never jump
// over a missing cell, a new heading or a paragraph boundary to find a row.
function flatProductionGrid(line: string) {
  if (!line.includes('规模以上工业主要产品产量')) return;
  const head = line.match(
    /(?:^|\s)((?:19|20)\d\d年(1[0-2]|0?[2-9])月份?(?:全国)?规模以上工业生产主要数据)\s+指标\s+(\2月)\s+(1月?[-—–至~]\2月)\s+绝对量\s+(同比增长\s*[（(][%％][）)])\s+绝对量\s+(同比增长\s*[（(][%％][）)])\s+/,
  );
  if (!head) return;
  const tail = line.slice(head.index! + head[0].length);
  const section = tail.match(/^(.*?)规模以上工业主要产品产量\s+/);
  if (!section || /指标|绝对量|同比|附注|[年月表|。]/.test(section[1])) return;
  // The value-added section before production has no absolute quantities.
  // Do not span free text or a separate statistical series.
  if (
    section[1] &&
    !/^(?:[\p{L}、，：:]+(?:\s+[\p{L}、，：:]+)?\s+…\s+[+−-]?\d+(?:\.\d+)?\s+…\s+[+−-]?\d+(?:\.\d+)?\s+)+$/u.test(
      section[1],
    )
  )
    return;
  const fields = tail.slice(section[0].length).trim().split(/\s+/);
  const rows: string[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const cells = fields.slice(i, i + 5);
    if (
      !/^(?:其中[：:])?[\p{L}\d·-]{1,40}(?:[（(][\p{L}\d%％]{1,16}[）)])?[（(]\p{L}{1,8}[）)]$/u.test(
        cells[0],
      ) ||
      !cells.slice(1).every((v) => /^[+−-]?\d+(?:\.\d+)?$/.test(v)) ||
      /^[+−-]?\d/.test(fields[i + 5] ?? '')
    )
      break;
    rows.push(cells.join(' | '));
  }
  return {
    header: [
      head[1],
      ['指标', head[3], head[4]].join(' | '),
      ['绝对量', head[5], '绝对量', head[6]].join(' | '),
    ].join('\n'),
    rows,
  };
}

// A statistical bulletin can span hundreds of rows but mention the subject
// just once. Preserve the matching row together with the table's own heading,
// date and denomination before spending the remaining budget on prose. Use
// original paragraph positions even when the two excerpts are far apart.
export function webTableExtract(
  lines: string[],
  query: string,
  budget: number,
) {
  const products = /产量/.test(query) ? productionTopics(query) : [];
  const words = products.length ? products : topicWords(query);
  if (!words.length) return '';
  const matches: {
    head: number;
    end: number;
    row: number;
    score: number;
    flat?: { header: string; text: string };
  }[] = [];
  const row = (s: string) => s.includes(' | ');
  const heading =
    /指标|项目|品种|单位|名称|同比|环比|\b(?:item|commodity|product|unit|indicator|year.on.year|quantity|value|category|date)\b/i;
  const values = /\|\s*[-−+]?[\d,.]+(?:[%％])?\s*(?:\||$)/;
  for (let i = 0; i < lines.length; i++) {
    const grid = flatProductionGrid(lines[i]);
    if (grid) {
      for (const [index, line] of grid.rows.entries()) {
        const label = line.split('|', 1)[0].normalize('NFKC').toLowerCase();
        const score = words.filter((word) => label.includes(word)).length;
        if (!score) continue;
        // Include nearby comparators with their own product name and unit.
        for (let j = index; j >= Math.max(0, index - 3); j--)
          matches.push({
            head: i,
            end: i,
            row: i,
            score: j === index ? score : 0,
            flat: { header: grid.header, text: grid.rows[j] },
          });
      }
      continue;
    }
    if (!row(lines[i])) continue;
    const start = i;
    // Neighbouring HTML tables can be flattened with no blank paragraph.
    // Never associate a later table's rows with a preceding period or unit.
    while (
      i + 1 < lines.length &&
      row(lines[i + 1]) &&
      !/^(?:指标|项目|品种|名称|item|commodity|product|indicator|category)\s*\|/i.test(
        lines[i + 1],
      )
    )
      i++;
    if (!heading.test(lines[start])) continue;
    let end = start + 1;
    while (
      end <= i &&
      end < start + 4 &&
      heading.test(lines[end]) &&
      !values.test(lines[end])
    )
      end++;
    let head = start;
    while (
      head > 0 &&
      start - head < 2 &&
      lines[head - 1].length <= 100 &&
      /单位|\bunit\b|(?:19|20)\d{2}/i.test(lines[head - 1])
    )
      head--;
    for (let n = end; n <= i; n++) {
      const line = lines[n];
      if (!values.test(line)) continue;
      const label = line
        .slice(0, line.indexOf('|'))
        .normalize('NFKC')
        .toLowerCase();
      const score = words.filter((w) => label.includes(w)).length;
      if (score) {
        matches.push({ head, end, row: n, score });
        // Monthly production releases list related products in blocks.
        // Preserve an adjacent breakdown with its own paired period labels,
        // after all direct matches. Never assign it the matched row's unit.
        if (
          /绝对量.*同比/.test(lines[end - 1]) &&
          n > end &&
          /^其中[：:]/.test(lines[n - 1].trim()) &&
          values.test(lines[n - 1])
        ) {
          matches.push({ head, end, row: n - 1, score: 0 });
          if (
            n > end + 1 &&
            values.test(lines[n - 2]) &&
            !/^其中[：:]/.test(lines[n - 2].trim())
          )
            matches.push({ head, end, row: n - 2, score: 0 });
        }
      }
    }
  }
  const blocks: string[] = [];
  const seen = new Set<string>();
  const label = (n: number) => '[网页 第 ' + (n + 1) + ' 段]\n';
  for (const match of matches.sort((a, b) => b.score - a.score)) {
    const { head, end, row, flat } = match;
    if (!lines[row]) continue;
    const header = flat?.header ?? lines.slice(head, end).join('\n');
    const text = flat?.text ?? lines[row];
    const key = header + '\n' + text;
    if (seen.has(key)) {
      if (!flat) lines[row] = '';
      continue;
    }
    // Retain both verbatim positions as one auditable passage. Independent
    // excerpts from the same web page must never inherit a table's units.
    const block = label(head) + header + '\n同表 ' + label(row) + text;
    if (block.length + 2 > budget) continue;
    seen.add(key);
    blocks.push(block);
    budget -= block.length + 2;
    if (!flat) lines[row] = '';
    if (blocks.length === 6) break;
  }
  return blocks.join('\n\n');
}
