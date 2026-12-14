'use client';

import { useState } from 'react';
import { ArrowUpRight, ChartCandlestick } from 'lucide-react';
import { chartCatalog } from '@/lib/charts/catalog';
import { prepareAnswerMarkdown } from '@/lib/utils/answerMarkdown';
import { cn } from '@/lib/utils';
import AnswerMarkdown from './MessageRenderer/AnswerMarkdown';

export default function ChartGallery({
  onChoose,
}: {
  onChoose?: (question: string) => void;
}) {
  const [selected, setSelected] = useState(0);
  const chart = chartCatalog[selected];
  const raw = '```echart\n' + JSON.stringify(chart.example, null, 2) + '\n```';
  const { markdown } = prepareAnswerMarkdown(raw, [], false);

  return (
    <section className="mx-auto max-w-4xl text-slate-900 dark:text-slate-100">
      <header className="flex items-center gap-2 mb-4">
        <ChartCandlestick size={19} className="text-sky-500" />
        <h3 className="font-medium">金融图表库</h3>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          示例数据
        </span>
      </header>
      <div className="flex flex-wrap gap-1.5">
        {chartCatalog.map(({ id, name }, index) => (
          <button
            type="button"
            key={id}
            aria-pressed={index === selected}
            onClick={() => setSelected(index)}
            className={cn(
              'rounded-lg px-2.5 py-2 text-xs transition-colors',
              index === selected
                ? 'bg-sky-500/10 text-sky-700 dark:text-sky-400'
                : 'bg-light-100 dark:bg-dark-secondary hover:text-sky-500',
            )}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
        {chart.description}
      </p>
      <AnswerMarkdown key={chart.id} sources={[]}>
        {markdown}
      </AnswerMarkdown>
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {chart.question}
        </p>
        {onChoose && (
          <button
            type="button"
            className="shrink-0 flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-2 text-white text-sm hover:bg-sky-700"
            onClick={() => onChoose(chart.question)}
          >
            填入提问 <ArrowUpRight size={15} />
          </button>
        )}
      </div>
    </section>
  );
}
