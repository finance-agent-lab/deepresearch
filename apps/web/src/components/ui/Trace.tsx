import { ChevronRight, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Trace({ children }: { children: ReactNode }) {
  return (
    <ol aria-label="执行时间线" className="space-y-0.5 text-[13px]">
      {children}
    </ol>
  );
}

// A step without detail is plain text. Only interactive rows enter the tab order.
export function TraceLine({
  icon: Icon,
  title,
  description,
  elapsed,
  status,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  elapsed?: string;
  status?: 'running' | 'error' | 'success';
  children?: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const line = (
    <>
      <span
        className={cn(
          'flex size-6 shrink-0 items-center justify-center',
          (status === 'running' || status === 'success') &&
            'text-blue-600 dark:text-blue-400',
        )}
      >
        {status === 'running' ? (
          <LoaderCircle
            aria-hidden
            size={15}
            className="motion-safe:animate-spin"
          />
        ) : (
          <Icon aria-hidden size={15} />
        )}
      </span>
      <span className="shrink-0">{title}</span>
      {description && (
        <span
          title={description}
          className="min-w-0 truncate text-neutral-500 dark:text-neutral-400"
        >
          {description}
        </span>
      )}
      {children && (
        <ChevronRight
          aria-hidden
          size={13}
          className={cn(
            'shrink-0 text-neutral-400 motion-safe:transition-transform',
            open && 'rotate-90',
          )}
        />
      )}
      {elapsed && (
        <span className="ml-auto shrink-0 pl-1 font-mono text-[11px] tabular-nums text-neutral-500 dark:text-neutral-400">
          {elapsed}
        </span>
      )}
    </>
  );
  const row = cn(
    'flex min-h-9 w-full items-center gap-2 rounded-lg pr-2 text-left',
    status === 'error'
      ? 'text-rose-600 dark:text-rose-400'
      : 'text-neutral-600 dark:text-neutral-300',
  );
  return (
    <li className="relative before:absolute before:-bottom-[9px] before:left-[11.5px] before:top-[29px] before:w-px before:bg-neutral-200 last:before:hidden dark:before:bg-neutral-700">
      {children ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
            className={cn(
              row,
              'transition-colors hover:bg-light-secondary dark:hover:bg-dark-secondary',
            )}
          >
            {line}
          </button>
          <div
            hidden={!open}
            id={id}
            className="ml-8 max-h-60 overflow-y-auto pb-2 pr-2 leading-relaxed text-neutral-600 [overflow-wrap:anywhere] dark:text-neutral-300"
          >
            {open && children}
          </div>
        </>
      ) : (
        <div className={row}>{line}</div>
      )}
    </li>
  );
}
