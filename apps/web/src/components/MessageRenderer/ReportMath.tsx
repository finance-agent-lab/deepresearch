import katex from 'katex';

export default function ReportMath({
  tex,
  mode,
}: {
  tex: string;
  mode?: string;
}) {
  if (typeof tex !== 'string') return <code>公式缺失</code>;
  let source = tex;
  const display = mode === 'block';
  const literal = () => (
    <code className="whitespace-pre-wrap [overflow-wrap:anywhere]">{source}</code>
  );
  let html: string;
  try {
    source = decodeURIComponent(tex);
    // Encoded CJK can exceed the rendering budget with a valid short formula.
    // Keep the existing KaTeX limit and show its complete source on overflow.
    if (tex.length > 16000) return literal();
    html = katex.renderToString(source, {
      displayMode: display,
      trust: false,
      maxExpand: 300,
      maxSize: 12,
      throwOnError: true,
      output: 'mathml',
    });
  } catch {
    return literal();
  }
  return (
    <span
      data-report-math={display ? 'block' : 'inline'}
      className={
        display
          ? 'block overflow-x-auto py-2'
          : 'inline-block max-w-full overflow-x-auto align-middle'
      }
      style={{ fontFamily: 'math', fontSize: '1.07em' }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
