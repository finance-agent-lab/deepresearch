import type { Chunk } from '../../types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { financialCells, type FinancialCell } from './financialTables.ts';
import { sentences } from './reportProse.ts';

type Hint = {
  line: number;
  subject: string;
  sourceSubject: string;
  sourceIndex: number;
  page?: number;
  fact: string;
};

const compact = (text: string) => text.normalize('NFKC').replace(/[\s*]/g, '');
const trusted = (source?: Chunk) =>
  source?.metadata.evidenceType === 'excerpt' &&
  !source.metadata.unverified &&
  !source.metadata.pdfPartial &&
  !source.metadata.needsReview &&
  !['ocr', 'vision'].includes(source.metadata.method);

// One direct name/year/metric slot and one citation. Never infer the
// subject of a table, comparative assertion or multi-source sentence.
function assertion(sentence: string) {
  const lead = compact(sentence).split('[')[0];
  const match = lead.match(
    /^(?:[^,;。:]{1,20}[,:])?([\p{Script=Han}]{2,14})((?:19|20)\d{2}年(?:第[一二三四]季度)?)([\p{Script=Han}]{0,12}?(?:收入|销售额|利润|现金流量净额|总资产|净资产))(?:为|达到|达|中,)?(?:([\p{Script=Han}]{2,14}?)(?:合计)?占(?:比为)?)?([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)([千亿万]?元|%)(?=$|[,;。])/u,
  );
  if (!match) return;
  const [, subject, period, metric, segment, value, unit] = match;
  if (
    /^(?:该|其|本|据|按|从|根据|截至|若|假设|相比|参照|以)/.test(subject) ||
    /(?:相较|比较|对比|预计|预测|假设|如果|若|能否|是否|可能|[“”「」?])/.test(
      lead,
    ) ||
    !!segment !== (unit === '%')
  )
    return;
  const refs = scanCitations(sentence);
  if (refs.length !== 1 || refs[0].ids.length !== 1 || refs[0].pages.length > 1)
    return;
  const fact = match[0].slice(match[0].lastIndexOf(period));
  return {
    subject,
    period,
    metric,
    segment,
    value,
    unit,
    fact,
    sourceIndex: refs[0].ids[0],
    page: refs[0].pages[0],
  };
}

type Fact = NonNullable<ReturnType<typeof assertion>>;

// A reporter's name or headline cannot establish ownership. Require the
// speaker in the amount sentence and a second, explicit results disclosure.
function speaker(f: Fact, parts: ReturnType<typeof evidencePassages>) {
  if (f.segment || !/^\d{4}年$/.test(f.period)) return;
  const statements = parts
    .filter((p) => !p.page && !p.needsReview)
    .flatMap((p) => compact(p.text).split(/[。；;]/));
  const amount = f.value + f.unit;
  const owners = new Set<string>();
  for (const statement of statements) {
    const [intro, ...clauses] = statement.split(
      /,(?!\d{3}(?:[,.]|[千亿万]?元))/,
    );
    const name = intro.match(
      /^([\p{Script=Han}]{2,14})(?:表示|披露|称|指出)$/u,
    )?.[1];
    if (!name) continue;
    const at = clauses.findIndex((c) =>
      ['达到', '达', '为', ''].some(
        (v) => c === f.period + f.metric + v + amount,
      ),
    );
    if (
      at !== 0 &&
      !(at === 1 && /(?:^|是)(?:本?公司|本集团)/.test(clauses[0]))
    )
      continue;
    const disclosure = new RegExp(
      '(?:^|,)' +
        name +
        '(?:披露|公布|发布)' +
        f.period +
        '(?:度业绩|度报告|年报|财报)',
    );
    if (statements.some((s) => s !== statement && disclosure.test(s)))
      owners.add(name);
  }
  if (owners.size === 1) return [...owners][0];
}

function sameCell(f: Fact, cell: FinancialCell) {
  return (
    cell.label === f.period &&
    cell.value === f.value &&
    cell.unit === f.unit &&
    !cell.restated &&
    !cell.continued &&
    (f.segment
      ? cell.segment === f.segment && cell.shareOf === f.metric
      : !cell.segment && cell.metric === f.metric)
  );
}

// A possible abbreviation is grounds to abstain, never proof of identity.
function possibleAlias(subject: string, name: string, context: string) {
  let i = 0;
  for (const letter of name) if (letter === subject[i]) i++;
  if (i === subject.length || subject.includes(name)) return true;
  return new RegExp(
    '(?:简称|称为|下称|记作|为|证券简称:|公司简称:)[:“「"]?' +
      subject +
      '(?=[”」",。;)\\n]|$)',
  ).test(context);
}

// A bold opening claim may name a different company from the first cited
// comparison. Require a printed stock name on a native cover, an actual
// cited page, and the same metric on both sides. This is not a verdict.
function openingSubject(
  line: string,
  sources: Chunk[],
): Omit<Hint, 'line'> | undefined {
  if (!/^\s*\*\*/.test(line)) return;
  const [lead, next] = sentences(line);
  if (!next || !lead.endsWith('**') || scanCitations(lead).length) return;
  const opening = compact(lead);
  const match = opening.match(
    /^([\p{Script=Han}]{2,12}?)的(经营现金流|营业收入|净利润|毛利率)/u,
  );
  if (!match) return;
  const [, subject, label] = match;
  if (
    /^(?:该|本|其|各|行业|集团|公司|企业|上述|如果|假如)/.test(subject) ||
    /比较|相比|对照|不同于|[？?]|(?:和|与|及).+的/.test(opening)
  )
    return;
  const refs = scanCitations(next);
  if (
    refs.length !== 1 ||
    refs[0].ids.length !== 1 ||
    refs[0].pages.length !== 1
  )
    return;
  const {
    ids: [sourceIndex],
    pages: [page],
  } = refs[0];
  const src = sources[sourceIndex - 1];
  if (!trusted(src)) return;
  const parts = evidencePassages(src);
  const cover = parts.find((p) => p.page === 1 && !p.needsReview);
  const name = cover?.text
    .normalize('NFKC')
    .match(
      /(?:公司|证券)代码:\s*\d{6}\s+(?:公司|证券)简称:\s*([\p{L}\d]{2,12})(?=\s|$)/u,
    )?.[1];
  if (
    !name ||
    !compact(next)
      .replace(/^(?:19|20)\d{2}年,?/, '')
      .startsWith(name)
  )
    return;
  const matches = (s: string) =>
    label === '经营现金流'
      ? /经营(?:活动)?(?:产生的)?现金流/.test(s)
      : s.includes(label);
  if (
    !matches(compact(next)) ||
    !parts.some(
      (p) => p.page === page && !p.needsReview && matches(compact(p.text)),
    )
  )
    return;
  return {
    subject,
    sourceSubject: name,
    sourceIndex,
    page,
    fact: opening.slice(0, 100),
  };
}

/** Advisory only. All references and line numbers are 1-based. */
export function subjectHints(text: string, sources: Chunk[]): Hint[] {
  const visible = maskNonProse(text);
  const hints: Hint[] = [];
  const cache = new Map<
    number,
    { parts: ReturnType<typeof evidencePassages>; cells?: FinancialCell[] }
  >();
  let context: string | undefined;
  const isAlias = (subject: string, name: string) => {
    context ??= [visible, ...sources.filter(trusted).map((s) => s.content)]
      .map(compact)
      .join('\n');
    return possibleAlias(subject, name, context);
  };
  for (const [i, line] of visible.split('\n').entries()) {
    if (!line.includes('[') || /^\s*[|#>]/.test(line)) continue;
    const opening = openingSubject(line, sources);
    if (opening && !isAlias(opening.subject, opening.sourceSubject)) {
      hints.push({ line: i + 1, ...opening });
      if (hints.length === 8) return hints;
    }
    for (const sentence of sentences(line)) {
      const f = assertion(sentence);
      if (!f) continue;
      const { sourceIndex, page, subject, fact } = f;
      const source = sources[sourceIndex - 1];
      if (
        !trusted(source) ||
        hints.some(
          (h) =>
            h.sourceIndex === sourceIndex &&
            h.page === page &&
            h.subject === subject &&
            h.fact === fact,
        )
      )
        continue;
      if (!cache.has(sourceIndex))
        cache.set(sourceIndex, { parts: evidencePassages(source) });
      const record = cache.get(sourceIndex)!;
      if (
        record.parts.some(
          (p) => !p.needsReview && compact(p.text).includes(subject),
        )
      )
        continue;
      let sourceSubject: string | undefined;
      if (page) {
        record.cells ??= financialCells(source, 'audit');
        const matches = record.cells.filter(
          (c) =>
            record.parts[c.partIndex]?.page === page &&
            !record.parts[c.partIndex].needsReview &&
            sameCell(f, c),
        );
        if (matches.length === 1) sourceSubject = matches[0].issuer;
      } else sourceSubject = speaker(f, record.parts);
      if (!sourceSubject || isAlias(subject, sourceSubject)) continue;
      hints.push({
        line: i + 1,
        subject,
        sourceSubject,
        sourceIndex,
        ...(page && { page }),
        fact,
      });
      if (hints.length === 8) return hints;
    }
  }
  return hints;
}
