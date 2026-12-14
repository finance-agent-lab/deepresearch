import {
  Check,
  ChevronDown,
  Sliders,
  Star,
  Telescope,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import { useChat } from '@/lib/hooks/useChat';

const modes = [
  {
    key: 'speed',
    title: 'Speed',
    description: '快速回答，研报执行一轮集中检索。',
    icon: Zap,
  },
  {
    key: 'balanced',
    title: 'Balanced',
    description: '追查补充披露，核对支撑结论的数据。',
    icon: Sliders,
  },
  {
    key: 'quality',
    title: 'Quality',
    description: '更充分地检索和核对资料，按问题需要生成报告。',
    icon: Star,
  },
  {
    key: 'deepResearch',
    title: 'Deep Research',
    description:
      '强制执行深度研究，分轮查证并撰写带引用的报告。需要更多时间和模型调用。',
    icon: Telescope,
  },
] as const;

export default function Optimization({
  compact = false,
}: {
  compact?: boolean;
}) {
  const { optimizationMode, setOptimizationMode } = useChat();
  const active = modes.find((item) => item.key === optimizationMode)!;
  const deep = optimizationMode === 'deepResearch';
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Popover className="relative">
        <PopoverButton
          type="button"
          title={'研究模式 · ' + active.title}
          aria-label={'选择研究模式，当前为 ' + active.title}
          className={cn(
            'flex items-center gap-1 rounded-lg px-1.5 py-2 text-xs hover:bg-light-200 dark:hover:bg-dark-200',
            deep
              ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
              : 'text-black/70 dark:text-white/70',
          )}
        >
          <active.icon size={16} />
          {(!compact || deep) && (
            <span
              className={
                compact ? 'hidden sm:inline' : 'hidden min-[420px]:inline'
              }
            >
              {active.title}
            </span>
          )}
          {deep && (
            <span className={compact ? 'sm:hidden' : 'min-[420px]:hidden'}>
              深研
            </span>
          )}
          <ChevronDown size={12} />
        </PopoverButton>
        <PopoverPanel
          anchor={{
            to: compact ? 'top start' : 'bottom start',
            gap: 8,
            padding: 12,
          }}
          className="z-[65] w-72 max-w-[calc(100vw-24px)] overflow-y-auto rounded-xl border border-light-200 bg-light-primary p-2 shadow-lg dark:border-dark-200 dark:bg-dark-primary"
        >
          {modes.map((mode) => (
            <PopoverButton
              type="button"
              key={mode.key}
              aria-pressed={optimizationMode === mode.key}
              onClick={() => setOptimizationMode(mode.key)}
              className={cn(
                'flex w-full flex-col gap-1 rounded-lg p-2 text-left text-xs text-black dark:text-white hover:bg-light-secondary dark:hover:bg-dark-secondary',
                optimizationMode === mode.key && 'bg-sky-500/10',
              )}
            >
              <span className="flex w-full items-center gap-2 font-medium">
                <mode.icon
                  size={16}
                  className="text-sky-600 dark:text-sky-400"
                />
                {mode.title}
                {optimizationMode === mode.key && (
                  <Check className="ml-auto text-sky-500" size={14} />
                )}
              </span>
              <span className="text-black/60 dark:text-white/60">
                {mode.description}
              </span>
            </PopoverButton>
          ))}
        </PopoverPanel>
      </Popover>
      {!compact && !deep && (
        <button
          type="button"
          title="Deep Research · 深度研究"
          aria-label="启用 Deep Research 深度研究"
          onClick={() => setOptimizationMode('deepResearch')}
          className="flex items-center gap-1 rounded-lg px-1 py-2 text-xs text-sky-700 hover:bg-sky-500/10 dark:text-sky-300"
        >
          <Telescope size={16} />
          <span className="hidden min-[350px]:inline">深度研究</span>
        </button>
      )}
    </div>
  );
}
