import type { Chunk } from '@/lib/types';
import { sourceNeedsReview } from '../../../../../utils/pdfEvidence.ts';
import { tableRuns } from '../../../sourceBoundaries.ts';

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
  for (const { isWordLike, segment } of segmenter.segment(clean)) {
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
  for (const [term] of clean.matchAll(/\p{Script=Han}{2,}/gu)) {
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
  const { title, url } = metadata;
  return (
    authority(url) &&
    statistic.test(title) &&
    /\d|数据表|tables?\b/i.test(title) &&
    !commentary.test(title)
  );
}

// On an annual series the highest-ranked release should not lose to a new
// host. Keep other regions and copies available, but give each requested
// year a turn before a second portal displaying the same dated bulletin.
export function annualRelease(metadata: Chunk['metadata']) {
  const { title, url, query = '' } = metadata;
  if (commentary.test(title) || /如何|编制方法|征集|申报/.test(title)) return;
  const name = title.match(
    /(?:19|20)\d\d年[^\d，。|]{0,32}(?:统计公报|行业运行情况)(?=\s*(?:[-_|–—]|$))/,
  )?.[0];
  if (!name || !query.includes(name.slice(0, 4))) return;
  return { primary: authority(url), sharedTitle: name };
}

export function publicationHint({ metadata, content }: Chunk) {
  const { title } = metadata;
  if (/如何|方法|解读|methodology|explainer/i.test(title)) return -0.12;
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
  return annualRelease(metadata)?.primary ? 0.18 : 0;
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
    m.pdfSegments ||
    (!m.plainBody && source.content.includes('[PDF 第 ')) ||
    sourceNeedsReview(source)
  )
    return;
  return m.plainBody
    ? source.content
    : source.content.replace(/^\[网页 第 \d+ 段\]$/gm, '').trim();
}

// Metadata is part of a version: an amended title or publication date can
// change the scope of a claim even if the entire body stayed unchanged.
function publication(source: Chunk) {
  const m = source.metadata;
  return JSON.stringify([
    m.title,
    m.publishedDate,
    m.publicationStatus,
    m.revision,
    m.webVisualStart,
    m.method,
    m.tableFormat,
    m.needsReview,
  ]);
}

// Prefer a parent to an identical embed, never to a different reading.
export function isEmbeddedPreview(source: Chunk, sources: Chunk[]) {
  const { url } = source.metadata;
  if (!/^https?:\/\/[^?#]+\/embed\/?$/.test(url)) return false;
  if (!webBody(source)) return false;
  const parent = url.replace(/\/embed\/?$/, '');
  return sources.some(
    (item) =>
      (item.metadata.url === parent || item.metadata.url === parent + '/') &&
      item.content === source.content &&
      publication(item) === publication(source) &&
      !!webBody(item),
  );
}

const platformNotice =
  /(?:^|\n)风险提示[：:]用户发表的.{0,16}仅代表个人观点，与.{1,16}的立场无关。投资决策需建立在独立思考之上。\s*$/;
const platformByline = /^发布于\d{4}-\d\d-\d\d \d\d:\d\d来自[^。，]{1,40}$/;

// Compare the entire text, including every note after a disclaimer. Deciding
// whether different renderings share a publisher belongs to source review.
export function createDispatchFilter() {
  const seen = new Map<string, Set<string>>();
  return (source: Chunk) => {
    if (!webBody(source)) return false;
    const versions = seen.get(source.content) ?? new Set<string>();
    const key = publication(source);
    if (versions.has(key)) return true;
    versions.add(key);
    seen.set(source.content, versions);
    return false;
  };
}

// Search portals often return the catalogue rather than a document. Preserve
// it when the catalogue or disclosure dates are themselves the subject.
function publicationIndex(lines: string[], title: string) {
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

const publisherNotice =
  /^(?:郑重声明[：:][^。]{0,76}传播更多信息[^。]{0,32}。(?:[^。]{0,32}不保证[^。]{1,220}。)?[^。]{0,32}不对您构成任何投资建议[^。]{0,28}风险自担。|凡本(?:报|网|站)注明[^。]{0,180}著作权[^。]{0,42}。未经[^。]{0,30}授权[^。]{0,120}追责的权利。(?:如需[^。]{0,120}@[\w.-]+。)?)$/;
const byline =
  /^(?:(?:数据来源|来源|作者|编辑)[：:][^。！？|]{1,45}|\||字号|\d{4}-\d{1,2}-\d{1,2}(?: \d{1,2}:\d{2})?)$/;

function publisherShell(body: string) {
  if (!/郑重声明|凡本(?:报|网|站)注明|风险提示/.test(body)) return false;
  const lines = body.split(/\n+/).map((s) => s.trim());
  // A ticker, timestamp and link to a filing supply no filing text.
  // Preserve even one extra statement or data row from a real post.
  if (platformNotice.test(body))
    return lines.every(
      (s) =>
        platformNotice.test(s) ||
        platformByline.test(s) ||
        /^(?:关注|网页链接|[\p{L}*]{2,20}[(（][A-Z]{2}\d{4,6}[)）]|[\p{L}*]{2,20}[:：]\s*\d{4}年(?:半?年度报告|第[一二三四]季度报告|年报)(?:摘要)?\s*网页链接)$/u.test(
          s,
        ),
    );
  if (!lines.some((s) => publisherNotice.test(s))) return false;
  const rest = lines.filter((s) => !publisherNotice.test(s) && !byline.test(s));
  if (!rest.length) return true;
  // Require a portal's registration footer and familiar controls. Do not
  // infer that a short unpunctuated line of article text is another menu.
  const footer =
    /^(?:信息网络传播视听节目许可证|\p{Script=Han}?ICP[证备])[^。！？|]{1,250}$/u;
  const menu =
    /^(?:关于我们|可持续发展|广告服务|供应商平台|联系我们|诚聘英才|法律声明|隐私保护|征稿启事|友情链接|意见与建议|扫一扫下载APP|关注\p{Script=Han}{2,8}|[\p{Script=Han}a-zA-Z]{0,10}(?:开户|交易|免费版|策略版|产品|产品介绍|Level-\d|投研助理|金融终端|微博|微信|基金|活期宝|理财|期货|官方网站))$/u;
  return (
    rest.some((s) => footer.test(s)) &&
    rest.filter((s) => menu.test(s)).length >= 3 &&
    rest.every(
      (s) => footer.test(s) || menu.test(s) || rest.includes('关注' + s),
    )
  );
}

export function unusablePage(source: Chunk) {
  // Quality was evaluated on the original. A window can start or end in
  // the middle of a quoted field, including a field with physical newlines.
  if (source.metadata.tableFormat === 'csv' && source.metadata.revision) return;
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
  const lines = body.split(/\n+/);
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
  if (publisherShell(body)) return 'navigation';
  if (!source.metadata.query) return;
  const query = source.metadata.query;
  // A two-column release often consists entirely of short text/value rows.
  // The heading, footer and cell lengths cannot turn such a table into a menu.
  let tabular: boolean | undefined;
  const hasRows = () =>
    (tabular ??= tableRuns(body, source.metadata.tableFormat).length > 0);
  if (publicationIndex(lines, source.metadata.title ?? '') && !hasRows())
    return 'navigation';
  // An agency's public enquiry archive may repeat each question several
  // times and omit the responses entirely. Do not treat it as an answer.
  const questions = lines.filter((s) => /[？?]/.test(s));
  const dated = /^\d{4}-\d{1,2}-\d{1,2}$/;
  if (
    questions.length >= 3 &&
    questions.length > new Set(questions).size &&
    lines.filter((s) => dated.test(s)).length >= 2 &&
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
    !lines.some(
      (line) =>
        /[。！？]|[a-z]{2,}[.!?](?:\s|$)|\d\s*(?:[%％万亿吨元台件]|\|\s*[+−-]?\d)/i.test(
          line,
        ) ||
        (line.length > 90 &&
          !/[@©]|客服|网安备|ICP备|版权所有|copyright/i.test(line)),
    ) &&
    !hasRows()
  )
    return 'navigation';
  if (
    /^(?:请问谁|谁知道|有谁知道|求助[:：])/i.test(
      source.metadata.title ?? '',
    ) &&
    !lines.some(
      (line) =>
        line.length >= 12 &&
        !/^[\d :./-]+$|首页\s*>|^(?:郑重声明|免责声明)[：:]/.test(line) &&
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
    !lines.some(
      (line) => line.length >= 65 || /\d\s*\|\s*[+−-]?\d/.test(line),
    ) &&
    !hasRows()
  )
    return 'navigation';

  // Only discard same-language misses. A translated source may have no
  // literal strings in common with the query. Never veto an explicit URL,
  // uploaded file, or transcript with this lexical signal.
  const words = topicWords(query);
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
