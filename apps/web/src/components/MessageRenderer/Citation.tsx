import type { Chunk } from '@/lib/types';
import { sourceReference } from '@/lib/utils/answerMarkdown';

export default function Citation({
  sources,
  sourceid,
}: {
  sources: Chunk[];
  sourceid: string;
}) {
  const id = Number(sourceid);
  const ref = sourceReference(sources[id - 1]);
  if (!ref)
    return (
      <sup className="ml-1 text-amber-700 dark:text-amber-300">
        [{Number.isSafeInteger(id) ? id : '?'} 来源待核]
      </sup>
    );

  const hint = [ref.title, ref.host, ref.detail].filter(Boolean).join(' · ');
  const label = `${id}${ref.kind === '搜索摘要' ? ' 摘要' : ''}`;
  const style =
    'ml-1 rounded-md bg-blue-500/10 px-1.5 py-0.5 align-[1px] text-xs font-medium text-blue-700 no-underline hover:bg-blue-500/20 dark:text-blue-300';

  return ref.href ? (
    <a
      href={ref.href}
      target="_blank"
      rel="noopener noreferrer"
      className={style}
      title={hint}
      aria-label={`来源 ${id} · ${hint}`}
    >
      {label}
    </a>
  ) : (
    <span className={style} title={hint}>
      {id} · {ref.title}
    </span>
  );
}
