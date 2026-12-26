'use client';

import {
  ArrowUpRight,
  BookOpen,
  ChartColumn,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  FileCheck2,
  FilePenLine,
  FileSearch,
  Globe,
  ListChecks,
  LoaderCircle,
  MessageSquare,
  PencilLine,
  Search,
  Sparkles,
  Workflow,
} from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { Chunk, ResearchBlockSubStep } from '@/lib/types';
import { sourceReference } from '@/lib/utils/answerMarkdown';
import type { Message } from './ChatWindow';
import { Trace, TraceLine } from './ui/Trace';
import { cn } from '@/lib/utils';

const reportSteps = {
  evidence: { label: '核对报告证据', icon: FileSearch },
  figures: { label: '核对图表数据', icon: ChartColumn },
  draft: { label: '撰写报告', icon: PencilLine },
  rewrite: { label: '修订报告', icon: FilePenLine },
  review: { label: '复核全文', icon: ListChecks },
  publish: { label: '终审并保存报告', icon: FileCheck2 },
};

function timestamp(start: Date, ms?: number) {
  if (ms == null || !Number.isFinite(ms)) return;
  return new Date(new Date(start).getTime() + ms).toLocaleTimeString('zh-CN', {
    hour12: false,
  });
}

function Duration({ message }: { message: Message }) {
  const live = message.status === 'answering';
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [live]);
  const ms = live
    ? now - new Date(message.createdAt).getTime()
    : message.durationMs;
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = live ? Math.floor(ms / 1000) : Math.round(ms / 1000);
  return (
    <span className="tabular-nums">
      {!live && '用时 '}
      {seconds < 1 && !live
        ? '不到 1 秒'
        : seconds < 60
          ? `${seconds} 秒`
          : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}
    </span>
  );
}

function Results({ items }: { items: Chunk[] }) {
  return (
    <ul className="divide-y divide-light-200 dark:divide-dark-200">
      {items.map((item, index) => {
        const ref = sourceReference(item);
        const name =
          ref?.title ||
          String(item.metadata?.fileName || item.metadata?.title || '来源待核');
        return (
          <li key={index} className="py-1.5">
            {ref?.href ? (
              <a
                href={ref.href}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex items-center gap-1.5 hover:text-blue-600 dark:hover:text-blue-400"
              >
                <span className="truncate">{name}</span>
                <ArrowUpRight className="shrink-0" size={13} />
              </a>
            ) : (
              name
            )}
            {ref && (
              <span className="block truncate text-xs text-neutral-500 dark:text-neutral-400">
                {ref.host || ref.detail}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ResearchStep({
  start,
  step,
  running,
}: {
  start: Date;
  step: ResearchBlockSubStep;
  running: boolean;
}) {
  const props = {
    elapsed: timestamp(start, step.elapsedMs),
    status: running ? ('running' as const) : undefined,
  };
  if (step.type === 'reasoning') {
    return (
      <TraceLine {...props} icon={Sparkles} title="分析问题">
        {step.reasoning && (
          <p className="whitespace-pre-wrap">{step.reasoning}</p>
        )}
      </TraceLine>
    );
  }
  if (step.type === 'searching' || step.type === 'upload_searching') {
    const web = step.type === 'searching';
    const queries = web ? step.searching : step.queries;
    return (
      <TraceLine
        {...props}
        icon={web ? Search : FileSearch}
        title={web ? '检索资料' : '检索附件'}
        description={queries?.[0]}
      >
        {queries?.length > 0 && (
          <ul className="space-y-1">
            {queries.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        )}
      </TraceLine>
    );
  }
  const files = step.type === 'upload_search_results';
  const reading = step.type === 'reading';
  const items = files ? step.results : step.reading;
  const title = files
    ? `找到 ${items.length} 条文档摘录`
    : reading
      ? `阅读 ${items.length} 个来源`
      : `找到 ${items.length} 条结果`;
  return (
    <TraceLine
      {...props}
      icon={files || reading ? BookOpen : Globe}
      title={title}
    >
      {items.length > 0 && <Results items={items} />}
    </TraceLine>
  );
}

export default function AssistantSteps({
  message,
  researchEnded,
}: {
  message: Message;
  researchEnded: boolean;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const live = message.status === 'answering';
  const failed = message.status === 'error';
  const research = message.responseBlocks.flatMap((block) =>
    block.type === 'research' ? block.data.subSteps : [],
  );
  const reports = message.reportHistory || [];
  const progress = message.reportProgress;
  const writing =
    researchEnded ||
    message.responseBlocks.some((block) => block.type === 'text');
  const open = expanded ?? (live || failed);
  const count = research.length + reports.length;
  const summary = failed
    ? '回答中断'
    : !live
      ? count
        ? '研究完成'
        : '回答完成'
      : progress
        ? '正在' + reportSteps[progress.stage].label
        : writing
          ? '正在生成回答'
          : count
            ? '正在研究'
            : '正在分析问题';

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={
          live ? `${summary}，${open ? '收起' : '展开'}执行时间线` : undefined
        }
        onClick={() => setExpanded(!open)}
        className="group -ml-1.5 flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-1.5 py-1.5 text-sm text-neutral-500 transition-colors hover:bg-light-secondary dark:text-neutral-400 dark:hover:bg-dark-secondary"
      >
        {live ? (
          <LoaderCircle
            size={16}
            className="text-blue-600 motion-safe:animate-spin dark:text-blue-400"
          />
        ) : failed ? (
          <CircleAlert size={16} className="text-rose-500" />
        ) : (
          <Workflow className="text-blue-600 dark:text-blue-400" size={16} />
        )}
        <span
          role={live ? 'status' : undefined}
          aria-atomic="true"
          className="text-left font-medium text-neutral-700 dark:text-neutral-300"
        >
          {summary}
          {progress && (
            <span className="font-normal">
              {' '}
              ·{' '}
              {progress.group
                ? `第 ${progress.group} 组，共 ${progress.total} 组` +
                  (progress.block
                    ? ' · 第 ' + progress.block + '/' + progress.blocks + ' 块'
                    : '')
                : `共 ${progress.total} 组`}
            </span>
          )}
        </span>
        {count > 0 && !progress && <span>{count} 个步骤</span>}
        <Duration message={message} />
        <ChevronRight
          size={13}
          className={cn(
            'motion-safe:transition-transform',
            open && 'rotate-90',
          )}
        />
      </button>
      <div id={id} hidden={!open} className="mt-1 max-w-xl">
        {open && (
          <Trace>
            <TraceLine
              icon={MessageSquare}
              title="收到问题"
              elapsed={timestamp(message.createdAt, 0)}
            />
            {research.map((step, index) => (
              <ResearchStep
                start={message.createdAt}
                key={step.id}
                step={step}
                running={
                  live && !writing && !progress && index === research.length - 1
                }
              />
            ))}
            {reports.map(
              ({ stage, group, total, block, blocks, elapsedMs }, index) => (
                <TraceLine
                  key={index}
                  icon={reportSteps[stage].icon}
                  title={reportSteps[stage].label}
                  description={
                    group
                      ? `第 ${group} 组，共 ${total} 组` +
                        (block ? ' · 第 ' + block + '/' + blocks + ' 块' : '')
                      : undefined
                  }
                  elapsed={timestamp(message.createdAt, elapsedMs)}
                  status={
                    live && index === reports.length - 1 ? 'running' : undefined
                  }
                />
              ),
            )}
            {live && !progress && (writing || !count) && (
              <TraceLine
                icon={PencilLine}
                title={writing ? '整理回答' : '分析问题'}
                status="running"
              />
            )}
            {!live && (
              <TraceLine
                icon={
                  failed
                    ? CircleAlert
                    : message.optimizationMode === 'deepResearch'
                      ? CheckCheck
                      : CircleCheck
                }
                title={failed ? '生成中断' : '完成回答'}
                status={failed ? 'error' : 'success'}
                elapsed={timestamp(message.createdAt, message.durationMs)}
              />
            )}
          </Trace>
        )}
        {progress && (
          <p className="ml-8 mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            全文通过终审并保存后即可下载。
          </p>
        )}
      </div>
    </div>
  );
}
