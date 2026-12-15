import {
  Popover,
  PopoverButton,
  PopoverPanel,
  Switch,
} from '@headlessui/react';
import { Globe, GlobeLock, GraduationCap, MessagesSquare } from 'lucide-react';
import { useChat } from '@/lib/hooks/useChat';
import { cn } from '@/lib/utils';
import { control, ControlHint, menu } from './controls';

const sourcesList = [
  { name: '网页', key: 'web', icon: Globe },
  { name: '学术', key: 'academic', icon: GraduationCap },
  { name: '讨论', key: 'discussions', icon: MessagesSquare },
];

export default function Sources({ initial }: { initial: boolean }) {
  const { sources, setSources, files } = useChat();
  const enabled = sourcesList.filter((item) => sources.includes(item.key));
  const label = enabled.length
    ? '研究来源 · ' + enabled.map((item) => item.name).join('、')
    : '已关闭在线来源';
  return (
    <Popover className="flex">
      <ControlHint label={label}>
        <PopoverButton
          type="button"
          aria-label={'选择研究来源，已启用 ' + sources.length + ' 项'}
          className={cn(
            control,
            'min-w-9',
            !sources.length && 'text-amber-700 dark:text-amber-400',
          )}
        >
          {sources.length ? <Globe size={17} /> : <GlobeLock size={17} />}
          <span className="hidden sm:inline">
            来源{sources.length > 1 && ' · ' + sources.length}
          </span>
        </PopoverButton>
      </ControlHint>
      <PopoverPanel
        transition
        anchor={{
          to: initial ? 'bottom start' : 'top start',
          gap: 8,
          padding: 12,
        }}
        className={cn(menu, 'w-56')}
      >
        <p className="px-2.5 py-2 text-xs text-neutral-500 dark:text-neutral-400">
          研究来源
        </p>
        {sourcesList.map(({ name, key, icon: Icon }) => (
          <Switch
            key={key}
            checked={sources.includes(key)}
            aria-label={name}
            onChange={(checked) =>
              setSources(
                checked
                  ? [...sources, key]
                  : sources.filter((source) => source !== key),
              )
            }
            className="group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-3 hover:bg-black/5 dark:hover:bg-white/10"
          >
            <Icon size={16} />
            {name}
            <span
              aria-hidden="true"
              className="ml-auto flex h-[18px] w-8 rounded-full bg-neutral-300 p-0.5 transition-colors group-data-[checked]:bg-blue-600 dark:bg-neutral-600 dark:group-data-[checked]:bg-blue-500"
            >
              <span className="size-3.5 rounded-full bg-white shadow-sm transition-transform group-data-[checked]:translate-x-3.5 motion-reduce:transition-none" />
            </span>
          </Switch>
        ))}
        {!sources.length && (
          <p className="px-2.5 py-2 text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            {files.length
              ? '仅使用已添加的附件。'
              : '已关闭在线来源。深度研究需要附件或在线来源。'}
          </p>
        )}
      </PopoverPanel>
    </Popover>
  );
}
