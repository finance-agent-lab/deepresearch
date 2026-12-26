// Offsets are in the original Markdown, so exports can leave every other byte
// (including code and existing links) intact.
export type CitationMatch = {
  index: number;
  end: number;
  ids: number[];
  page?: number;
  pages: number[];
};

type Fence = {
  index: number;
  end: number;
  language: string;
  body: string;
  closed: boolean;
};

// One fence grammar for streaming, verification and both kinds of export.
export function* markdownFences(text: string): Generator<Fence> {
  let open:
    | { index: number; marker: string; language: string; start: number }
    | undefined;
  function block(
    start: NonNullable<typeof open>,
    stop: number,
    end: number,
    closed: boolean,
  ) {
    const { language } = start;
    const body = text.slice(start.start, stop);
    return { index: start.index, end, language, body, closed };
  }
  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/gm)) {
    const end = line.index + line[0].length;
    if (!open) {
      open = {
        index: line.index,
        marker: line[1],
        language: line[2].trim(),
        start: end + (text[end] === '\r' ? 2 : 1),
      };
    } else if (line[1].startsWith(open.marker) && !line[2].trim()) {
      yield block(open, line.index, end, true);
      open = undefined;
    }
  }
  if (open) yield block(open, text.length, text.length, false);
}

// Literal boundaries must survive the renderer's size budget. Stop an
// unclosed TeX opener at the next opener so it cannot claim another formula.
export const inlineMathOrCode =
  /`+[^\n`]*`+|(?<!\\)\\\(((?:(?!(?<!\\)\\\()[\s\S])+?)\\\)|(?<!\\)\\\[((?:(?!(?<!\\)\\\[)[\s\S])+?)\\\]|\$\$([\s\S]+?)\$\$|(?<![\\$])\$(?![\s$])([^$\n]+)\$(?![\d$])/g;
export const isShortMath = (text?: string) =>
  !text || /[a-zA-Z\\_^=]/.test(text);

// Keep the exact UTF-16 addresses for writing, reviewing and delivery.
// Formula delimiters on opposite sides of a fence cannot close each other.
export function protectedBlocks(text: string) {
  const ranges: { index: number; end: number }[] = [];
  let cursor = 0;
  function collect(end: number) {
    for (const match of text.slice(cursor, end).matchAll(inlineMathOrCode)) {
      if (!match[2] && !match[3] && !match[0].includes('\n')) continue;
      const index = cursor + match.index;
      ranges.push({ index, end: index + match[0].length });
    }
  }
  for (const fence of markdownFences(text)) {
    collect(fence.index);
    ranges.push({ index: fence.index, end: fence.end });
    cursor = fence.end;
  }
  collect(text.length);
  return ranges;
}

// A page locator is not a Markdown link, even without whitespace after ].
// Bound the number of pages in one locator and never infer intermediate pages.
const locator =
  /^[ \t]*[（(]?[ \t]*(?:(?:PDF|原文)[ \t]*)?(?:物理[ \t]*)?(?:第[ \t]*\d+(?:[ \t]*(?:页[ \t]*)?[,，、–—至~-][ \t]*(?:第[ \t]*)?\d+){0,31}[ \t]*页|(?:pp?|pages?)\.?[ \t]*\d+(?:[ \t]*[,，、–—~-][ \t]*\d+){0,31}\b)/i;

function blank(text: string) {
  return text.replace(/[^\r\n]/g, ' ');
}

const webLocator =
  /^[ \t]*[（(][ \t]*网页[ \t]*第[^)）\r\n。！？.]{0,240}段[ \t]*[)）]/;

function pageLabel(suffix: string) {
  const label = suffix.match(locator)?.[0];
  if (
    suffix.startsWith('(') &&
    label &&
    !/^[ \t]*\)/.test(suffix.slice(label.length))
  )
    return;
  return label;
}

export function replaceFences(
  text: string,
  replace: (block: Fence, raw: string) => string,
  prose: (raw: string) => string = (raw) => raw,
) {
  let result = '';
  let cursor = 0;
  for (const block of markdownFences(text)) {
    result +=
      prose(text.slice(cursor, block.index)) +
      replace(block, text.slice(block.index, block.end));
    cursor = block.end;
  }
  return result + prose(text.slice(cursor));
}

export function withoutFences(text: string) {
  return replaceFences(text, (_, raw) => blank(raw));
}

// Match each prose span independently, as the Markdown renderer does. An
// incomplete formula cannot hide a citation or control tag across a fence.
export function maskMarkdownLiterals(text: string, protectShortMath = true) {
  return replaceFences(
    text,
    (_, raw) => blank(raw),
    (prose) =>
      prose.replace(inlineMathOrCode, (match, _a, _b, _c, short) => {
        if (!short) return blank(match);
        if (protectShortMath) return isShortMath(short) ? blank(match) : match;
        // A pair of currency signs is ambiguous for the privacy filter.
        // Allow a single explicit TeX label, never a span containing both
        // a label and other potentially private text.
        return /^\\(?:text|texttt|mathrm|mathtt)\{[ \t]*<\/?think>[ \t]*\}$/i.test(short)
          ? blank(match)
          : match;
      }),
  );
}

export function maskNonProse(text: string) {
  let result = maskMarkdownLiterals(text);
  // Protect the whole label, not just its final bracket, for [[n]](url).
  const definitions = new Set<string>();
  result = result.replace(
    /^ {0,3}\[([^\]\r\n]+)\]:[ \t]*\S+.*$/gm,
    (line, name) => {
      definitions.add(name.toLowerCase());
      return blank(line);
    },
  );
  result = result
    .replace(/<a\b[^>]*>[\s\S]*?<\/a>|<https?:\/\/[^>\s]+>/gi, blank)
    .replace(
      /!?\[(?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])*\]\((?:[^()\r\n]|\([^()\r\n]*\))*\)/g,
      (link) => {
        const suffix = link.slice(link.indexOf('](') + 1);
        return /^\[\d/.test(link) &&
          (pageLabel(suffix) || webLocator.test(suffix))
          ? link
          : blank(link);
      },
    );
  if (!definitions.size) return result;
  return result.replace(
    /\[((?:[^\[\]\r\n]|\[[^\[\]\r\n]*\])+)\](?:\[([^\[\]\r\n]*)\])?/g,
    (link, label, key) =>
      definitions.has((key || label).toLowerCase()) ? blank(link) : link,
  );
}

export function scanCitations(text: string): CitationMatch[] {
  const prose = maskNonProse(text);
  const result: CitationMatch[] = [];
  for (const match of prose.matchAll(
    /(?<![!\\])\[(\d+(?:[ \t]*[,，、][ \t]*\d+)*)\]/g,
  )) {
    const end = match.index + match[0].length;
    const suffix = pageLabel(prose.slice(end, end + 256));
    // An incomplete or unfamiliar Markdown destination remains a link.
    if (
      prose[end] === '(' &&
      !suffix &&
      !webLocator.test(prose.slice(end, end + 256))
    )
      continue;
    const pages = [...new Set((suffix?.match(/\d+/g) ?? []).map(Number))];
    result.push({
      index: match.index,
      end,
      ids: [...new Set(match[1].split(/[,，、]/).map(Number))],
      page: pages[0],
      pages,
    });
  }
  return result;
}

function locatorEnd(text: string, ref: CitationMatch) {
  const suffix = text.slice(ref.end, ref.end + 256);
  // Keep malformed paragraph numbers attached as well. The evidence
  // checker must see them and reject the location, never widen its scope.
  const web = suffix.match(webLocator)?.[0];
  if (web) return ref.end + web.length;
  const broken = suffix.match(/^[ \t]*[（(][ \t]*网页[ \t]*第/);
  if (broken) return ref.end + broken[0].length;
  const label = pageLabel(suffix);
  if (!label) return ref.end;
  const end = ref.end + label.length;
  const opener = label.trimStart()[0];
  if (opener !== '(' && opener !== '（') return end;
  const close = text.slice(end).match(/^[ \t]*[)）]/)?.[0];
  return close ? end + close.length : end;
}

// Keep UTF-16 positions intact. Source ids, physical pages and web
// paragraph numbers cannot serve as a reported amount or an answer.
export function maskReferences(line: string) {
  let result = '';
  let cursor = 0;
  for (const ref of scanCitations(line)) {
    const end = locatorEnd(line, ref);
    result += line.slice(cursor, ref.index) + ' '.repeat(end - ref.index);
    cursor = end;
  }
  return result + line.slice(cursor);
}

// Used after a closing quotation mark. Keep the quoted sentence's own
// citation and locator, never the following sentence or its references.
export function trailingCitations(text: string) {
  if (!/^[ \t]*\[\d/.test(text)) return 0;
  let end = 0;
  for (const ref of scanCitations(text)) {
    if (!/^[ \t]*$/.test(text.slice(end, ref.index))) break;
    end = locatorEnd(text, ref);
  }
  return end;
}

// A writer may attach its citations directly to the outside of a sentence.
// Only move a complete, unambiguous trailing cluster, including PDF locators.
// Never attach a freestanding prefix, cross a line, or rewrite a quoted source.
export function normalizeCitationPosition(text: string) {
  if (!/[。！？.!?]\[\d/.test(text)) return text;
  const refs = scanCitations(text);
  const unquoted = text.replace(
    /“[^”\r\n]*”|‘[^’\r\n]*’|「[^」\r\n]*」|『[^』\r\n]*』|"[^"\r\n]*"/g,
    blank,
  );
  let output = '';
  let cursor = 0;
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const mark = ref.index - 1;
    if (mark <= cursor || !'。！？.!?'.includes(unquoted[mark])) continue;
    if (/[\s。！？.!?]/u.test(text[mark - 1])) continue;
    // Ordered lists, abbreviations and URL punctuation are not prose endings.
    const before = text.slice(Math.max(0, mark - 256), mark);
    if (/(?:^|\s)https?:\/\/\S+$/iu.test(before)) continue;
    if (
      text[mark] === '.' &&
      (/(?:^|\n)[ \t]*\d+$/u.test(before) ||
        /(?:^|\s)(?:[a-z]|pp?|dr|mrs?|ms|prof|e\.g|i\.e)$/iu.test(before))
    )
      continue;
    let end = locatorEnd(text, ref);
    while (
      i + 1 < refs.length &&
      /^[ \t]*$/.test(text.slice(end, refs[i + 1].index))
    ) {
      end = locatorEnd(text, refs[++i]);
    }
    if (end < text.length && !/[\s|]/.test(text[end])) continue;
    const tail = text.slice(ref.index, end);
    if (/[（(][^）)]*$/.test(tail)) continue;
    output +=
      text.slice(cursor, mark) + text.slice(ref.index, end) + text[mark];
    cursor = end;
  }
  return output + text.slice(cursor);
}

export function replaceCitations(
  text: string,
  replace: (citation: CitationMatch, raw: string) => string,
) {
  let result = '';
  let cursor = 0;
  for (const citation of scanCitations(text)) {
    result += text.slice(cursor, citation.index);
    result += replace(citation, text.slice(citation.index, citation.end));
    cursor = citation.end;
  }
  return result + text.slice(cursor);
}
