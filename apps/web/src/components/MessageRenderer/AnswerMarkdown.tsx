'use client';

import Markdown, { MarkdownToJSX, RuleType } from 'markdown-to-jsx';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import { cn } from '@/lib/utils';
import type { Chunk } from '@/lib/types';
import ReportMath from './ReportMath';
import ThinkBox from '../ThinkBox';
import Citation from './Citation';
import CodeBlock from './CodeBlock';
import EChart, { ChartPending } from './EChart';

export default function AnswerMarkdown({
  children,
  sources,
  thinkingEnded = true,
  canExport = true,
}: {
  children: string;
  sources: Chunk[];
  thinkingEnded?: boolean;
  canExport?: boolean;
}) {
  const markdownOverrides: MarkdownToJSX.Options = {
    forceWrapper: true,
    renderRule(next, node, renderChildren, state) {
      if (node.type === RuleType.codeInline) {
        return <code key={state.key}>{node.text}</code>;
      }

      if (node.type === RuleType.codeBlock) {
        if (node.lang === 'echart-pending')
          return <ChartPending key={state.key} />;
        if (/^echarts?$/i.test(node.lang || '')) {
          return (
            <EChart
              key={state.key}
              code={node.text.trim()}
              sources={sources}
              canExport={canExport}
            />
          );
        }

        return (
          <CodeBlock key={state.key} language={node.lang || ''}>
            {node.text}
          </CodeBlock>
        );
      }

      return next();
    },
    overrides: {
      reportmath: { component: ReportMath },
      think: {
        component: ({ children }: { children: string }) => (
          <ThinkBox content={children} thinkingEnded={thinkingEnded} />
        ),
      },
      citation: {
        component: ({ sourceid, page, multipage }) => (
          <Citation
            sourceid={sourceid}
            sources={sources}
            page={page}
            multipage={multipage === 'yes'}
          />
        ),
      },
      table: {
        component: ({ children }) => (
          <div className="max-w-full overflow-x-auto">
            <table className="w-full tabular-nums [&_td]:min-w-24 [&_th]:min-w-24">
              {children}
            </table>
          </div>
        ),
      },
    },
  };

  return (
    <TooltipProvider delayDuration={250}>
      <Markdown
        className={cn(
          'prose prose-neutral dark:prose-invert prose-headings:font-semibold prose-headings:tracking-tight prose-h1:mb-4 prose-h1:text-2xl prose-h2:mb-2 prose-h2:mt-7 prose-h2:text-xl prose-h3:mt-5 prose-h3:mb-2 prose-h3:text-lg prose-p:my-3 prose-pre:p-0 prose-li:my-1 prose-a:text-blue-600 dark:prose-a:text-blue-400',
          'block max-w-none text-[15px] leading-[1.85] text-neutral-800 [overflow-wrap:anywhere] dark:text-neutral-200 sm:text-base [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-black/5 [&_:not(pre)>code]:px-1 dark:[&_:not(pre)>code]:bg-white/10 prose-code:before:content-none prose-code:after:content-none',
        )}
        options={markdownOverrides}
      >
        {children}
      </Markdown>
    </TooltipProvider>
  );
}
