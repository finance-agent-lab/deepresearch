import {
  Check,
  ChevronDown,
  Scale,
  Sparkles,
  Telescope,
  Zap,
} from 'lucide-react';
import {
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from '@headlessui/react';
import { cn } from '@/lib/utils';
import { useChat } from '@/lib/hooks/useChat';
import { control, menu } from './controls';

const modes = [
  {
    key: 'speed',
    title: '快速',
    description: '快速回答，撰写研报时集中检索一轮。',
    icon: Zap,
  },
  {
    key: 'balanced',
    title: '均衡',
    description: '补充检索，核对支撑结论的数据。',
    icon: Scale,
  },
  {
    key: 'quality',
    title: '精研',
    description: '更充分地查证资料，按需生成报告。',
    icon: Sparkles,
  },
  {
    key: 'deepResearch',
    title: '深度研究',
    description: '多轮查证并撰写带引用的报告，需要更多时间和模型调用。',
    icon: Telescope,
  },
] as const;

export default function Optimization({ initial }: { initial: boolean }) {
  const { optimizationMode, setOptimizationMode } = useChat();
  const active = modes.find((mode) => mode.key === optimizationMode)!;
  const deep = optimizationMode === 'deepResearch';
  return (
    <Listbox value={optimizationMode} onChange={setOptimizationMode}>
      <ListboxButton
        type="button"
        title={'研究模式 · ' + active.title}
        aria-label={'选择研究模式，当前为 ' + active.title}
        className={cn(
          control,
          'group gap-1',
          deep &&
            'bg-blue-500/10 text-blue-700 hover:text-blue-800 dark:text-blue-300',
        )}
      >
        <active.icon size={17} />
        <span className="hidden min-[390px]:inline">{active.title}</span>
        {deep && (
          <span className="hidden min-[350px]:inline min-[390px]:hidden">
            深研
          </span>
        )}
        <ChevronDown
          size={13}
          className="opacity-75 transition-transform group-data-[open]:rotate-180 motion-reduce:transition-none"
        />
      </ListboxButton>
      <ListboxOptions
        transition
        modal={false}
        anchor={{
          to: initial ? 'bottom start' : 'top start',
          gap: 8,
          padding: 12,
        }}
        className={cn(menu, 'w-72')}
      >
        {modes.map((mode) => (
          <ListboxOption
            key={mode.key}
            value={mode.key}
            className="flex cursor-pointer items-start gap-2.5 rounded-xl p-2.5 text-left data-[focus]:bg-black/5 dark:data-[focus]:bg-white/10"
          >
            <mode.icon size={16} className="mt-0.5 shrink-0" />
            <span className="flex-1">
              <span className="flex items-center gap-2 font-medium">
                {mode.title}
                {mode.key === optimizationMode && (
                  <Check
                    size={16}
                    className="ml-auto text-blue-600 dark:text-blue-400"
                  />
                )}
              </span>
              <span className="mt-0.5 block text-xs leading-5 text-neutral-500 dark:text-neutral-400">
                {mode.description}
              </span>
            </span>
          </ListboxOption>
        ))}
      </ListboxOptions>
    </Listbox>
  );
}
