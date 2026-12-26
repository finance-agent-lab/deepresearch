import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from '@headlessui/react';
import { ArrowUpRight, BookOpen, ChevronDown, Search, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { Chunk } from '@/lib/types';
import { sourcePreview, sourceReference } from '@/lib/utils/answerMarkdown';

export const resultButtonClass =
  'inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] text-neutral-500 transition-colors hover:bg-light-secondary hover:text-neutral-900 focus-visible:outline-blue-500 dark:text-neutral-400 dark:hover:bg-dark-secondary dark:hover:text-neutral-100';

export function ResultsDialog({
  open,
  onClose,
  title,
  count,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} className="relative z-[70]">
      <DialogBackdrop
        transition
        className="fixed inset-0 bg-black/30 transition-opacity duration-150 data-[closed]:opacity-0 motion-reduce:transition-none"
      />
      <div className="fixed inset-0 flex items-end justify-center sm:items-center sm:p-5">
        <DialogPanel
          transition
          className="flex max-h-[85dvh] w-full max-w-2xl flex-col rounded-t-2xl border border-light-200 bg-light-primary pb-[env(safe-area-inset-bottom)] text-neutral-900 shadow-2xl transition-opacity duration-150 data-[closed]:opacity-0 motion-reduce:transition-none dark:border-dark-300 dark:bg-dark-secondary dark:text-neutral-100 sm:rounded-2xl"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-light-200 px-5 py-3 dark:border-dark-300">
            <DialogTitle className="font-medium">{title}</DialogTitle>
            {count !== undefined && (
              <span className="text-sm tabular-nums text-neutral-500 dark:text-neutral-400">
                {count}
              </span>
            )}
            <button
              type="button"
              data-autofocus
              aria-label="关闭"
              onClick={onClose}
              className="-mr-2 ml-auto rounded-lg p-2 text-neutral-500 hover:bg-light-secondary hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-dark-300 dark:hover:text-neutral-100"
            >
              <X size={17} />
            </button>
          </div>
          {children}
        </DialogPanel>
      </div>
    </Dialog>
  );
}

function SourceList({ sources }: { sources: Chunk[] }) {
  const [query, setQuery] = useState('');
  const rows = useMemo(
    () =>
      sources.map((source, i) => ({
        id: i + 1,
        ref: sourceReference(source),
        content: source.content,
      })),
    [sources],
  );
  const filter = query.trim().toLowerCase();
  const visible = filter
    ? rows.filter(({ id, ref, content }) =>
        [id, ref?.title, ref?.host, ref?.detail, content].some((value) =>
          String(value ?? '')
            .toLowerCase()
            .includes(filter),
        ),
      )
    : rows;

  return (
    <>
      {rows.length > 6 && (
        <label className="mx-5 mt-4 flex items-center gap-2 rounded-xl border border-light-200 px-3 py-2 text-sm focus-within:border-blue-500 dark:border-dark-300">
          <Search size={16} className="shrink-0 text-neutral-500" />
          <input
            type="search"
            aria-label="筛选来源"
            placeholder="搜索来源或摘录"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full min-w-0 bg-transparent outline-none"
          />
        </label>
      )}
      <ol className="divide-y divide-light-200 overflow-y-auto overscroll-contain px-5 dark:divide-dark-300">
        {visible.map(({ id, ref, content }) => (
          <li key={id} className="flex gap-3 py-4 text-sm">
            <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-blue-50 px-1 text-xs font-medium tabular-nums text-blue-700 dark:bg-blue-400/10 dark:text-blue-300">
              {id}
            </span>
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <div className="font-medium leading-6">
                {ref?.href ? (
                  <a
                    href={ref.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hover:text-blue-600 hover:underline dark:hover:text-blue-400"
                  >
                    {ref.title} <ArrowUpRight className="inline" size={14} />
                  </a>
                ) : (
                  ref?.title || '来源待核'
                )}
              </div>
              {ref && (
                <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
                  {[ref.host, ref.detail].filter(Boolean).join(' · ')}
                </p>
              )}
              {content && (
                <div className="text-[13px] leading-relaxed text-neutral-600 dark:text-neutral-300">
                  {content.length <= 100 ? (
                    <p className="whitespace-pre-wrap">{content}</p>
                  ) : (
                    <details className="group">
                      <summary className="flex cursor-pointer items-start gap-2 hover:text-blue-600 dark:hover:text-blue-400 [&::-webkit-details-marker]:hidden">
                        <span className="shrink-0 text-blue-600 group-open:hidden dark:text-blue-400">
                          展开摘录
                        </span>
                        <span className="line-clamp-2 group-open:hidden">
                          {sourcePreview(content, 100)}
                        </span>
                        <span className="hidden group-open:inline">
                          收起摘录
                        </span>
                        <ChevronDown
                          size={14}
                          className="mt-1 shrink-0 group-open:rotate-180"
                        />
                      </summary>
                      <p className="mt-2 whitespace-pre-wrap rounded-lg bg-light-secondary p-3 dark:bg-dark-primary">
                        {content}
                      </p>
                    </details>
                  )}
                </div>
              )}
            </div>
          </li>
        ))}
        {!visible.length && (
          <li
            role="status"
            className="py-12 text-center text-sm text-neutral-500 dark:text-neutral-400"
          >
            没有匹配的来源
          </li>
        )}
      </ol>
    </>
  );
}

export default function MessageSources({ sources }: { sources: Chunk[] }) {
  const [open, setOpen] = useState(false);
  if (!sources.length) return null;

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={resultButtonClass}
      >
        <BookOpen size={15} /> {sources.length} 个来源
      </button>
      <ResultsDialog
        open={open}
        onClose={() => setOpen(false)}
        title="检索资料与摘录"
        count={sources.length}
      >
        <SourceList sources={sources} />
      </ResultsDialog>
    </>
  );
}
