// A4 with 17 mm margins leaves 176 mm. Split wide tables into consecutive
// bands and use the same one-based row number in each. Repeating an arbitrary
// first cell (possibly a long paragraph) could multiply the size of the PDF.
export function printColumnGroups(width: number) {
  const perBand = width > 7 ? 6 : 7;
  const groups: number[][] = [];
  for (let start = 0; start < width; start += perBand)
    groups.push(
      Array.from(
        { length: Math.min(width - start, perBand) },
        (_, i) => start + i,
      ),
    );
  return groups;
}

export class PrintLimitError extends Error {}

// Guard each expansion independently. Text, dense tables and SVGs of the same
// byte length have very different costs. Never pass a prefix to the renderer.
export class PrintBudget {
  private nodes = 100_000;

  constructor(raw: string) {
    if (Buffer.byteLength(raw, 'utf8') > 2 * 1024 * 1024)
      throw new PrintLimitError();
  }

  reserve(nodes: number) {
    this.nodes -= nodes;
    if (this.nodes < 0) throw new PrintLimitError();
  }

  checkOutput(html: string) {
    if (Buffer.byteLength(html, 'utf8') > 16 * 1024 * 1024)
      throw new PrintLimitError();
    // Include generated MathML, chart paths, repeated headers and references.
    const tags = /<[a-z]/gi;
    let count = 0;
    while (tags.exec(html))
      if (++count > 100_000) throw new PrintLimitError();
  }
}
