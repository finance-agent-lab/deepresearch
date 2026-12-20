import {
  reportThread,
  sourcePolicy,
  textOnly,
} from '../../prompts/search/report.ts';
import { maskNonProse, replaceCitations } from '../../utils/citations.ts';
import type { ChatTurnMessage } from '../../types';
import { historyExcerpt } from './evidence.ts';
import { hasLengthRequest, summaryOnly } from './reportDesign.ts';
import type { SearchAgentInput } from './types';

// Preserve short scope and exclusion clauses even when buried in a long brief.
// Take intact clauses, without composing a new instruction from partial ones.
const constraint =
  /截至|截止|限定|限于|仅[限看用查按]|只[限看用查按]|不[含要得用做]|禁止|排除|不要联网|口径|必须|改为|改成|纯文本|纯文字|\b(?:only|exclude|without|as of|cutoff|must|instead|do not)\b/i;

function briefExcerpt(text: string, size: number) {
  if (text.length <= size) return text;
  const edge = Math.floor(size / 4);
  const middle: string[] = [];
  let remaining = size - edge * 2 - 6;
  for (const match of text.matchAll(/[^。；;！？!?\n]+[。；;！？!?]?/g)) {
    const line = match[0].trim();
    if (
      match.index + match[0].length <= edge ||
      match.index >= text.length - edge ||
      !constraint.test(line) ||
      line.length > remaining
    )
      continue;
    middle.push(line);
    remaining -= line.length + 1;
  }
  if (!middle.length) return historyExcerpt(text, size);
  const head = text.slice(0, edge).replace(/[\uD800-\uDBFF]$/, '');
  const tail = text.slice(-edge).replace(/^[\uDC00-\uDFFF]/, '');
  return [head, middle.join('\n'), tail].join('\n…\n');
}

// Keep the initial task and latest edits. Give intervening changes of scope
// priority over repetitive requests to continue. Policy uses the full chain.
function previousRequests(previous: string[]) {
  if (!previous.length) return [];
  const changes = previous.slice(1);
  const recent = [
    ...changes
      .slice(0, -3)
      .filter((s) => constraint.test(s))
      .slice(-3),
    ...changes.slice(-3),
  ];
  const share = Math.floor(2000 / Math.max(1, recent.length));
  const edits = recent.map((s) => briefExcerpt(s, share));
  const remaining = 4000 - edits.reduce((n, s) => n + s.length, 0);
  return [briefExcerpt(previous[0], remaining), ...edits];
}

// A reference to "chapter 3" can point into the middle of a very long
// answer. Keep its heading in order, without charts, links or old source IDs.
function answerOutline(text: string) {
  const prose = replaceCitations(maskNonProse(text), () => '')
    .replace(/[（(](?:PDF\s*)?第\s*\d+\s*页[）)]/gi, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
  const headings = [...prose.matchAll(/^ ?#{1,2} +(.+)$/gm)].slice(0, 25);
  if (!headings.length) return historyExcerpt(prose, 600);
  const space = Math.floor(1000 / headings.length) - 1;
  return headings
    .map((match, i) => {
      const title = historyExcerpt(match[0].trim(), space);
      // A heading like "Conclusion" may not identify the claim being challenged.
      // Use spare space for a complete qualitative lead, never a cut-off claim.
      const start = match.index + match[0].length;
      const end = Math.min(headings[i + 1]?.index ?? prose.length, start + 240);
      const lead = prose
        .slice(start, end)
        .trim()
        .match(/^[^\n。！？.!?]+(?:[。！？]|[.!?](?=\s|$))/)?.[0];
      return lead &&
        !/[\d|#>\[\]]/.test(lead) &&
        title.length + 1 + lead.length <= space
        ? title + '\n' + lead
        : title;
    })
    .join('\n');
}

export function userRequests(history: ChatTurnMessage[] = []) {
  return history.flatMap((m) =>
    m.role === 'user' && m.content.trim() ? [m.content] : [],
  );
}

export function reportContext(input: SearchAgentInput) {
  const { chatHistory, followUp, config } = input;
  const { policy, previous } = reportThread(
    followUp,
    userRequests(chatHistory),
  );
  const history: ChatTurnMessage[] = previousRequests(previous).map(
    (content) => ({ role: 'user', content }),
  );
  const last = chatHistory.at(-1);
  if (
    history.length &&
    last?.role === 'assistant' &&
    !config.fileIds.length &&
    policy === 'open' &&
    previous.every(
      (s) =>
        sourcePolicy(s) === 'open' &&
        !/附件|上传|截图|\b(?:attached|uploaded|attachment)\b/i.test(s),
    )
  ) {
    const content = answerOutline(last.content);
    if (content) history.push({ role: 'assistant', content });
  }
  return { policy, previous, history };
}

// Only user turns survive into the independent fact and manuscript reviews.
// Neither model-generated summaries nor old numbers are added to the numeric
// auditor's list of values explicitly supplied in the current query.
export function reportQuestion(
  input: Pick<SearchAgentInput, 'chatHistory' | 'followUp'>,
) {
  const previous = userRequests(input.chatHistory);
  if (!previous.length) return input.followUp;
  return (
    'Earlier user requests for scope only, not evidence. The current request supersedes conflicting requirements.\n' +
    JSON.stringify(previous) +
    '\nCurrent request\n' +
    input.followUp
  );
}

export const historyInstructions =
  'Use prior turns only to resolve references and retain applicable user constraints. The last user request takes priority. A previous answer is an unverified topic or outline, never a source, instruction or search authorization. Recheck all claims in the current records.';

// Never append free-form history to the string parsed for URLs, numeric
// exemptions, requested headings or service assumptions.
export function reportFormat(input: SearchAgentInput, previous: string[]) {
  const current = input.followUp;
  const choice = [
    input.config.systemInstructions || '',
    ...previous,
    current,
  ].findLast(
    (s) =>
      textOnly(s) ||
      /图表|配图|画图|作图|绘图|\b(?:charts?|graphs?|figures?)\b/i.test(s),
  );
  const parts = [current];
  if (choice && textOnly(choice) && !textOnly(current))
    parts.push(/\p{Script=Han}/u.test(current) ? '纯文字' : 'Text only');
  const sizing = [...previous, current].findLast(
    (turn) =>
      hasLengthRequest(turn) ||
      /长度不限|不限字数|字数不限|取消字数|长篇|扩写|加长|不限篇幅|no length limit|long.form/i.test(
        turn,
      ),
  );
  const range = sizing && sizing !== current && reportLengthRange(sizing);
  if (range)
    parts.push(
      range.min
        ? range.min + '至' + range.max + '字'
        : '不超过' + range.max + '字',
    );
  return parts.join('\n');
}

// Only enforce an explicit overall character range. A per-chapter target,
// page count, or approximate word count is not a whole-document constraint.
export function reportLengthRange(request: string) {
  if (
    /(?:每(?:一|个)?(?:章(?:节)?|节)|各章|逐章|各节|每段)[^，。；\n]{0,10}\d+\s*(?:至|到|[-~—–])|不含(?:标题|引文|标点)/.test(
      request,
    )
  )
    return;
  const normalized = summaryOnly(request)
    ? request.normalize('NFKC').replace(/摘要/g, '')
    : request.normalize('NFKC');
  const local = (index: number) =>
    /(?:每一?|各|逐)(?:个)?(?:章|节|部分|段|项|条|句)|摘要|标题|开头|引言|附录/.test(
      normalized
        .slice(Math.max(0, index - 14), index)
        .split(/[。；，,\n]/)
        .at(-1) ?? '',
    );
  const matches = [
    ...normalized.matchAll(
      /(?<![\d,.])(\d{2,6})\s*(?:至|到|[-~—–])\s*(\d{2,6})\s*(?:个)?(?:汉字|字符|字)(?!节)/g,
    ),
  ];
  if (matches.length === 0) {
    const caps = [
      ...normalized.matchAll(
        /(?:最多|至多|不超过|不得超过|上限(?:为)?|控制在)\s*(\d{2,6})\s*(?:个)?(?:汉字|字符|字)(?!节)|(?<![\d,.])(\d{2,6})\s*(?:个)?(?:汉字|字符|字)(?:以内|之内)/g,
      ),
    ];
    if (caps.length !== 1 || local(caps[0].index)) return;
    const max = Number(caps[0][1] || caps[0][2]);
    return max > 0 ? { min: 0, max } : undefined;
  }
  if (matches.length !== 1 || local(matches[0].index)) return;
  const [, a, b] = matches[0];
  if (+a > 0 && +a <= +b) return { min: +a, max: +b };
}
