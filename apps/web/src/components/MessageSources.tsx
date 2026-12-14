import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { ArrowUpRight, FileText, Globe, X } from 'lucide-react';
import { useState } from 'react';
import type { Chunk } from '@/lib/types';
import { sourceReference } from '@/lib/utils/answerMarkdown';

export default function MessageSources({ sources }: { sources: Chunk[] }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {sources.slice(0, 3).map((source, i) => {
        const ref = sourceReference(source);
        const Icon = ref?.href ? Globe : FileText;
        const Card = ref?.href ? 'a' : 'button';
        return (
          <Card
            key={i}
            {...(ref?.href
              ? { href: ref.href, target: '_blank', rel: 'noopener noreferrer' }
              : { type: 'button' as const, onClick: () => setOpen(true) })}
            className="flex min-w-0 flex-col gap-2 rounded-lg bg-light-100 p-3 text-left text-xs hover:bg-light-200 dark:bg-dark-100 dark:hover:bg-dark-200"
          >
            <span className="w-full truncate font-medium dark:text-white">
              [{i + 1}] {ref?.title || '来源待核'}
            </span>
            <span className="flex w-full items-center gap-1 text-slate-600 dark:text-slate-400">
              <Icon className="shrink-0" size={14} />
              <span className="truncate">
                {ref?.kind} {ref?.host}
              </span>
            </span>
          </Card>
        );
      })}
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-light-100 p-3 text-sm font-medium text-sky-700 hover:bg-light-200 dark:bg-dark-100 dark:text-sky-400 dark:hover:bg-dark-200"
      >
        查看全部资料 ({sources.length})
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        className="relative z-50"
      >
        <div className="fixed inset-0 bg-black/35" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel className="flex max-h-[85dvh] w-full max-w-2xl flex-col rounded-2xl bg-white p-5 text-slate-900 shadow-xl dark:bg-dark-secondary dark:text-slate-100">
            <div className="flex items-center justify-between gap-3 pb-3">
              <DialogTitle className="text-lg font-medium">
                检索资料与摘录
              </DialogTitle>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <ol className="divide-y divide-light-200 overflow-y-auto dark:divide-dark-200">
              {sources.map((source, i) => {
                const ref = sourceReference(source);
                return (
                  <li key={i} className="space-y-1 break-words py-3">
                    <div className="text-sm font-medium">
                      [{i + 1}]{' '}
                      {ref?.href ? (
                        <a
                          href={ref.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sky-700 hover:underline dark:text-sky-400"
                        >
                          {ref.title}{' '}
                          <ArrowUpRight className="inline" size={14} />
                        </a>
                      ) : (
                        ref?.title || '来源待核'
                      )}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      {[ref?.host, ref?.detail].filter(Boolean).join(' · ')}
                    </p>
                    {source.content && (
                      <details className="text-sm leading-relaxed">
                        <summary className="cursor-pointer">
                          查看检索内容
                        </summary>
                        <div className="mt-2 whitespace-pre-wrap rounded-lg bg-light-100 p-3 dark:bg-dark-100">
                          {source.content}
                        </div>
                      </details>
                    )}
                  </li>
                );
              })}
            </ol>
          </DialogPanel>
        </div>
      </Dialog>
    </div>
  );
}
