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
    let { language } = start;
    let body = text.slice(start.start, stop);
    // Some older answers put the language on the first line inside a bare fence.
    const standalone = !language && /^\s*echarts?[ \t]*(?:\r?\n|$)/i.exec(body);
    if (standalone) {
      language = 'echart';
      body = body.slice(standalone[0].length);
    }
    if (/^echarts?$/i.test(language)) language = 'echart';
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

export const inlineMathOrCode =
  /`+[^\n`]*`+|\\\(([\s\S]{1,3000}?)\\\)|\\\[([\s\S]{1,3000}?)\\\]|\$\$([\s\S]{1,3000}?)\$\$|(?<![\\$])\$(?![\s$])([^$\n]{1,500}?)\$(?![\d$])/g;
export const isShortMath = (text?: string) =>
  !text || /[a-zA-Z\\_^=]/.test(text);

// A page locator is not a Markdown link, even without whitespace after ].
// Bound the number of pages in one locator and never infer intermediate pages.
const locator =
  /^[ \t]*[（(]?[ \t]*(?:PDF[ \t]*)?(?:物理[ \t]*)?(?:第[ \t]*\d+(?:[ \t]*(?:页[ \t]*)?[,，、–—至~-][ \t]*(?:第[ \t]*)?\d+){0,31}[ \t]*页|(?:pp?|pages?)\.?[ \t]*\d+(?:[ \t]*[,，、–—~-][ \t]*\d+){0,31}\b)/i;

function blank(text: string) {
  return text.replace(/[^\r\n]/g, ' ');
}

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
) {
  let result = '';
  let cursor = 0;
  for (const block of markdownFences(text)) {
    result +=
      text.slice(cursor, block.index) +
      replace(block, text.slice(block.index, block.end));
    cursor = block.end;
  }
  return result + text.slice(cursor);
}

export function withoutFences(text: string) {
  return replaceFences(text, (_, raw) => blank(raw));
}

export function maskNonProse(text: string) {
  let result = withoutFences(text);
  result = result.replace(inlineMathOrCode, (match, _a, _b, _c, short) =>
    isShortMath(short) ? blank(match) : match,
  );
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
        return /^\[\d/.test(link) && pageLabel(suffix) ? link : blank(link);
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
    if (prose[end] === '(' && !suffix) continue;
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
