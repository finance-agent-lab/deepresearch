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
    'bg-light-secondary dark:bg-dark-secondary px-1 rounded ml-1 no-underline text-xs text-black/70 dark:text-white/70 relative';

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
