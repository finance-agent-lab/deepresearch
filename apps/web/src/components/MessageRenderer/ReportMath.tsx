import katex from 'katex';

export default function ReportMath({
  tex,
  mode,
}: {
  tex: string;
  mode?: string;
}) {
  if (typeof tex !== 'string' || tex.length > 16000) return null;
  let source = tex;
  const display = mode === 'block';
  let html: string;
  try {
    source = decodeURIComponent(tex);
    html = katex.renderToString(source, {
      displayMode: display,
      trust: false,
      maxExpand: 300,
      maxSize: 12,
      throwOnError: true,
      output: 'mathml',
    });
  } catch {
    return <code>{source}</code>;
  }
  return (
    <span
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
