import { useChat } from '@/lib/hooks/useChat';
import {
  Popover,
  PopoverButton,
  PopoverPanel,
  Switch,
} from '@headlessui/react';
import {
  GlobeIcon,
  GraduationCapIcon,
  NetworkIcon,
} from '@phosphor-icons/react';

const sourcesList = [
  { name: '网页 · Web', key: 'web', icon: GlobeIcon },
  { name: '学术 · Academic', key: 'academic', icon: GraduationCapIcon },
  { name: '讨论 · Social', key: 'discussions', icon: NetworkIcon },
];

export default function Sources({ compact = false }: { compact?: boolean }) {
  const { sources, setSources, files } = useChat();
  const label = '选择研究来源，已启用 ' + sources.length + ' 项';
  return (
    <Popover className="relative">
      <PopoverButton
        type="button"
        aria-label={label}
        title={label}
        className={
          'flex items-center justify-center rounded-lg hover:bg-light-200 dark:hover:bg-dark-200 ' +
          (compact ? 'p-1 ' : 'p-2 ') +
          (sources.length
            ? 'text-black/60 dark:text-white/60'
            : 'text-amber-600 dark:text-amber-400')
        }
      >
        <GlobeIcon size={18} />
      </PopoverButton>
      <PopoverPanel
        anchor={{
          to: compact ? 'top start' : 'bottom end',
          gap: 8,
          padding: 12,
        }}
        className="z-[65] w-56 rounded-xl border border-light-200 dark:border-dark-200 bg-light-primary dark:bg-dark-primary p-2 shadow-lg"
      >
        {sourcesList.map(({ name, key, icon: Icon }) => (
          <label
            key={key}
            className="flex items-center justify-between gap-2 rounded-lg px-2 py-3 text-xs hover:bg-light-secondary dark:hover:bg-dark-secondary cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Icon size={16} />
              {name}
            </span>
            <Switch
              checked={sources.includes(key)}
              aria-label={name}
              onChange={(checked) =>
                setSources(
                  checked
                    ? [...sources, key]
                    : sources.filter((source) => source !== key),
                )
              }
              className="group relative flex h-4 w-7 shrink-0 cursor-pointer rounded-full bg-light-200 dark:bg-white/10 p-0.5 data-[checked]:bg-sky-500"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none inline-block size-3 rounded-full bg-white transition group-data-[checked]:translate-x-3"
              />
            </Switch>
          </label>
        ))}
        {!sources.length && (
          <p className="px-2 py-2 text-xs text-slate-500 dark:text-slate-400">
            {files.length
              ? '仅使用已添加的附件。'
              : '已关闭在线来源。深度研究需要附件或在线来源。'}
          </p>
        )}
      </PopoverPanel>
    </Popover>
  );
}
