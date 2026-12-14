'use client';

import Markdown, { MarkdownToJSX, RuleType } from 'markdown-to-jsx';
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
        return `\`${node.text}\``;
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
        component: ({ sourceid }) => (
          <Citation sourceid={sourceid} sources={sources} />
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
    <Markdown
      className={cn(
        'prose prose-h1:mb-3 prose-h2:mb-2 prose-h2:mt-6 prose-h2:font-[800] prose-h3:mt-4 prose-h3:mb-1.5 prose-h3:font-[600] dark:prose-invert prose-p:leading-relaxed prose-pre:p-0 font-[400]',
        'max-w-none break-words text-black dark:text-white',
      )}
      options={markdownOverrides}
    >
      {children}
    </Markdown>
  );
}
