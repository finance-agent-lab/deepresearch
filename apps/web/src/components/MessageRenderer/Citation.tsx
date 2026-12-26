import { useRef, useState } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { Chunk } from '@/lib/types';
import { sourceReference } from '@/lib/utils/answerMarkdown';

export default function Citation({
  sources,
  sourceid,
  page,
  multipage,
  chart = false,
}: {
  sources: Chunk[];
  sourceid: string;
  page?: string;
  multipage?: boolean;
  chart?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const previewTap = useRef(false);
  const id = Number(sourceid);
  const ref = sourceReference(
    sources[id - 1],
    page === undefined ? undefined : Number(page),
  );
  if (!ref)
    return (
      <sup className="ml-1 text-amber-700 dark:text-amber-300">
        [{Number.isSafeInteger(id) ? id : '?'} 来源待核]
      </sup>
    );

  const detail = [ref.detail, ref.host].filter(Boolean).join(' · ');
  const label = chart
    ? `[${id}] ${ref.kind}`
    : `${id}${ref.kind === '搜索摘要' ? ' 摘要' : ''}`;
  const trigger = {
    'aria-label': `来源 ${id} · ${ref.title} · ${detail}`,
    className:
      'ml-1 rounded-md bg-blue-500/10 px-1.5 py-0.5 align-[1px] text-xs font-medium text-blue-700 no-underline hover:bg-blue-500/20 focus-visible:outline-blue-500 dark:text-blue-300',
  };

  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger
        asChild
        onPointerDown={(event) => {
          previewTap.current = event.pointerType === 'touch' && !open;
        }}
        onClick={(event) => {
          // Preserve normal link and keyboard behavior. On a touch screen the
          // first tap shows the excerpt, and a second tap follows the link.
          if (!ref.href || (previewTap.current && event.detail)) {
            event.preventDefault();
            setOpen(true);
          }
          previewTap.current = false;
        }}
      >
        {ref.href ? (
          <a
            {...trigger}
            href={ref.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {label}
            {multipage && ref.page && ' p.' + ref.page}
          </a>
        ) : (
          <button type="button" {...trigger}>
            {id} ·{' '}
            <span className="inline-block max-w-[min(12rem,55vw)] truncate align-bottom">
              {ref.title}
            </span>
            {multipage && ref.page && ' p.' + ref.page}
          </button>
        )}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          collisionPadding={12}
          hideWhenDetached
          className="z-[75] max-h-[var(--radix-tooltip-content-available-height)] w-80 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-light-200 bg-light-primary p-3 text-sm text-neutral-900 shadow-lg [overflow-wrap:anywhere] dark:border-dark-300 dark:bg-dark-secondary dark:text-neutral-100"
        >
          <div className="line-clamp-2 font-medium">
            [{id}] {ref.title}
          </div>
          <div className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            {detail}
          </div>
          {ref.excerpt && (
            <p className="mt-2 text-[13px] leading-relaxed">{ref.excerpt}</p>
          )}
          {ref.previewOnly && (
            <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
              此处仅预览，可在来源列表中展开本条摘录。
            </p>
          )}
          {ref.href && (
            <div className="mt-2 text-xs text-blue-600 dark:text-blue-400">
              点击编号打开原文 ↗
            </div>
          )}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
