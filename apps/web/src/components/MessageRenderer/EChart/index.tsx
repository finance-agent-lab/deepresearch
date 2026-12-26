'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import {
  ChartColumn,
  CodeXml,
  Download,
  LoaderCircle,
  Table2,
} from 'lucide-react';
import type { Chunk } from '@/lib/types';
import { cn } from '@/lib/utils';
import Citation from '../Citation';
import CodeBlock from '../CodeBlock';
import {
  chartDisclosure,
  isTwoPeriodChart,
  parseChart,
  type ChartData,
} from './parse';
import type { mountChart } from './engine';
import { chartTable } from './table';

export function ChartPending() {
  return (
    <div
      role="status"
      className="not-prose my-4 flex items-center gap-2 rounded-xl border border-light-200 dark:border-dark-200 px-4 py-5 text-sm text-slate-500 dark:text-slate-400"
    >
      <LoaderCircle size={16} className="animate-spin" /> 正在生成图表…
    </div>
  );
}

function DataTable({ data }: { data: ChartData }) {
  const { columns, rows } = chartTable(data);
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
        <thead className="sticky top-0 bg-light-100 dark:bg-dark-200">
          <tr>
            {columns.map((name, i) => (
              <th
                className="p-2 first:text-left font-medium"
                scope="col"
                key={i}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={i}
              className="border-b border-light-200 dark:border-dark-200"
            >
              {row.map((cell, j) => (
                <td className="p-2 first:text-left" key={j}>
                  {cell ?? '—'}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const views = [
  { name: 'Chart', icon: ChartColumn },
  { name: 'Data', icon: Table2 },
  { name: 'JSON', icon: CodeXml },
] as const;

function EChart({
  code,
  sources,
  canExport = true,
}: {
  code: string;
  sources: Chunk[];
  canExport?: boolean;
}) {
  const parsed = useMemo(() => parseChart(code, sources), [code, sources]);
  const { data } = parsed;
  const { resolvedTheme } = useTheme();
  const [view, setView] = useState<(typeof views)[number]['name']>('Chart');
  const request = useMemo(
    () => ({ data, view, resolvedTheme }),
    [data, view, resolvedTheme],
  );
  const [result, setResult] = useState<{
    request: typeof request;
    failed: boolean;
  }>();
  const failed = result?.request === request && result.failed;
  const ready = result?.request === request && !result.failed;
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<ReturnType<typeof mountChart> | null>(null);

  useEffect(() => {
    const { data, view, resolvedTheme } = request;
    if (!data || view !== 'Chart') return;
    let cancelled = false;
    import('./engine')
      .then(({ mountChart }) => {
        if (cancelled || !host.current) return;
        instance.current = mountChart(
          host.current,
          data,
          resolvedTheme === 'dark',
        );
        setResult({ request, failed: false });
      })
      .catch(() => {
        if (!cancelled) setResult({ request, failed: true });
      });
    return () => {
      cancelled = true;
      instance.current?.dispose();
      instance.current = null;
    };
  }, [request]);

  if (!data) {
    return (
      <details className="not-prose my-4 rounded-xl border border-light-200 dark:border-dark-200 p-3 text-sm">
        <summary className="cursor-pointer text-amber-700 dark:text-amber-300">
          {parsed.error} · 查看原始数据
        </summary>
        <CodeBlock language="json">{code}</CodeBlock>
      </details>
    );
  }

  const compact = isTwoPeriodChart(data);
  const title = data.title?.text || data.series[0].name || 'Chart';
  return (
    <figure className="not-prose my-5 min-w-0 overflow-hidden rounded-2xl border border-light-200 dark:border-dark-200 bg-white dark:bg-dark-secondary p-3 sm:p-4 text-slate-900 dark:text-slate-100">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <figcaption className="text-base font-medium break-words">
          {title}
          {data.series[0].type === 'candlestick' && (
            <span className="ml-2 inline-flex gap-1.5 text-xs">
              <span className="text-rose-600 dark:text-rose-400">▲ 涨</span>
              <span className="text-emerald-700 dark:text-emerald-400">
                ▼ 跌
              </span>
            </span>
          )}
        </figcaption>
        <div className="flex items-center gap-1">
          <div className="flex gap-0.5 rounded-lg bg-light-100 dark:bg-dark-primary p-1">
            {views.map(({ name, icon: Icon }) => (
              <button
                type="button"
                key={name}
                title={name}
                aria-label={name}
                aria-pressed={view === name}
                onClick={() => setView(name)}
                className={cn(
                  'rounded-md p-1.5 transition-colors',
                  view === name
                    ? 'bg-white dark:bg-dark-200 text-sky-600 dark:text-sky-400 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-sky-500',
                )}
              >
                <Icon size={16} />
              </button>
            ))}
          </div>
          {canExport && view === 'Chart' && (
            <button
              type="button"
              aria-label="Download PNG"
              title="Download PNG"
              disabled={!ready}
              onClick={() => instance.current?.download()}
              className="p-2 text-slate-500 dark:text-slate-400 hover:text-sky-500 disabled:opacity-40"
            >
              <Download size={16} />
            </button>
          )}
        </div>
      </div>
      {view === 'Chart' && (
        <div className="relative">
          <div
            ref={host}
            role="img"
            aria-label={title}
            className={cn(
              'w-full',
              compact
                ? 'h-32'
                : data.series[0].type === 'candlestick'
                  ? 'h-[360px] sm:h-[400px]'
                  : 'h-64 sm:h-80',
              failed && 'hidden',
            )}
          />
          {!ready && !failed && (
            <LoaderCircle
              aria-label="Loading chart"
              className="absolute left-1/2 top-1/2 animate-spin text-sky-500"
            />
          )}
          {failed && (
            <>
              <p role="status" className="mb-2 text-sm">
                Chart unavailable. Showing data.
              </p>
              <DataTable data={data} />
            </>
          )}
        </div>
      )}
      {view === 'Data' && <DataTable data={data} />}
      {view === 'JSON' && <CodeBlock language="json">{code}</CodeBlock>}
      <p
        className={cn(
          'mt-2 text-xs',
          data.sourceIndices
            ? 'text-slate-500 dark:text-slate-400'
            : 'text-amber-700 dark:text-amber-300',
        )}
      >
        {chartDisclosure(data, parsed.scenario)}
      </p>
      {data.sourceIndices && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-light-200 dark:border-dark-200 pt-3 text-xs text-slate-500 dark:text-slate-400">
          数据来源
          {Array.from(new Set(data.sourceIndices)).flatMap((id) => {
            const pages = parsed.pages?.get(id) ?? [undefined];
            return pages.map((page) => (
              <Citation
                key={`${id}-${page}`}
                sources={sources}
                sourceid={String(id)}
                page={page?.toString()}
                multipage={pages.length > 1}
                chart
              />
            ));
          })}
        </div>
      )}
    </figure>
  );
}

// Streaming creates a new sources array on each token, but the source blocks
// and completed chart are stable. Keep the canvas (and user selection) alive.
export default memo(
  EChart,
  (a, b) =>
    a.canExport === b.canExport &&
    a.code === b.code &&
    a.sources.length === b.sources.length &&
    a.sources.every((source, i) => source === b.sources[i]),
);
