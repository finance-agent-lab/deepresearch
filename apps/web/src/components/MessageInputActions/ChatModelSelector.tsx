import { Check, ChevronDown, Cpu, LoaderCircle, Search } from 'lucide-react';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import { useEffect, useState } from 'react';
import type { MinimalProvider } from '@/lib/models/types';
import { useChat } from '@/lib/hooks/useChat';
import { cn } from '@/lib/utils';
import { control, menu } from './controls';

export default function ModelSelector({ initial }: { initial: boolean }) {
  const { chatModelProvider } = useChat();

  return (
    <Popover className="ml-auto flex min-w-0 max-w-52">
      <PopoverButton
        aria-label={'选择 OpenAI 聊天模型，当前为 ' + chatModelProvider.key}
        title={'OpenAI · ' + chatModelProvider.key}
        type="button"
        className={cn(control, 'group min-w-0 shrink gap-1')}
      >
        <Cpu size={16} className="shrink-0 min-[360px]:hidden" />
        <span className="hidden truncate min-[360px]:inline">
          {chatModelProvider.key}
        </span>
        <ChevronDown
          size={13}
          className="shrink-0 opacity-75 transition-transform group-data-[open]:rotate-180 motion-reduce:transition-none"
        />
      </PopoverButton>
      <PopoverPanel
        transition
        focus
        anchor={{ to: initial ? 'bottom end' : 'top end', gap: 8, padding: 12 }}
        className={cn(menu, 'w-72')}
      >
        <ModelOptions />
      </PopoverPanel>
    </Popover>
  );
}

// Fetch only when opened. A conversation can be resumed without another model request.
function ModelOptions() {
  const { setChatModelProvider, chatModelProvider } = useChat();
  const [providers, setProviders] = useState<MinimalProvider[]>();
  const [error, setError] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const loadProviders = async () => {
      try {
        const res = await fetch('/api/providers', {
          signal: controller.signal,
        });
        if (!res.ok) throw new Error();
        const data: { providers: MinimalProvider[] } = await res.json();
        setProviders(data.providers);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    };
    void loadProviders();
    return () => controller.abort();
  }, []);

  const needle = query.trim().toLowerCase();
  const matches = providers
    ?.map((provider) => ({
      ...provider,
      chatModels: provider.chatModels.filter((model) =>
        [provider.name, model.name, model.key].some((value) =>
          value.toLowerCase().includes(needle),
        ),
      ),
    }))
    .filter((provider) => provider.chatModels.length);

  return (
    <>
      <label className="flex items-center gap-2 border-b border-black/5 px-2.5 dark:border-white/10">
        <Search size={16} className="shrink-0 text-neutral-500" />
        <input
          type="search"
          aria-label="搜索 OpenAI 模型"
          placeholder="搜索模型…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-sm outline-none placeholder:text-neutral-500 dark:placeholder:text-neutral-400"
        />
      </label>
      <div className="max-h-64 overflow-y-auto overscroll-contain">
        {error ? (
          <p role="alert" className="p-5 text-center text-sm">
            读取模型失败，请重新打开。
          </p>
        ) : !matches ? (
          <div role="status" className="flex justify-center p-5">
            <LoaderCircle size={18} className="motion-safe:animate-spin" />
            <span className="sr-only">正在读取模型</span>
          </div>
        ) : !matches.length ? (
          <p role="status" className="p-5 text-center text-sm">
            {needle ? '未找到匹配的模型' : '尚未配置 OpenAI 聊天模型'}
          </p>
        ) : (
          matches.map(({ id, name, chatModels }) => (
            <div key={id}>
              <p
                className="truncate px-2.5 py-2 text-xs text-neutral-500 dark:text-neutral-400"
                title={name}
              >
                {name}
              </p>
              {chatModels.map((model) => {
                const selected =
                  id === chatModelProvider.providerId &&
                  model.key === chatModelProvider.key;
                return (
                  <PopoverButton
                    key={model.key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setChatModelProvider({ providerId: id, key: model.key });
                      localStorage.setItem('chatModelProviderId', id);
                      localStorage.setItem('chatModelKey', model.key);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl p-2.5 text-left hover:bg-black/5 focus-visible:bg-black/5 dark:hover:bg-white/10 dark:focus-visible:bg-white/10"
                  >
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {model.name}
                      {model.key !== model.name && (
                        <span className="block text-xs text-neutral-500 dark:text-neutral-400">
                          {model.key}
                        </span>
                      )}
                    </span>
                    {selected && (
                      <Check
                        size={16}
                        className="text-blue-600 dark:text-blue-400"
                      />
                    )}
                  </PopoverButton>
                );
              })}
            </div>
          ))
        )}
      </div>
    </>
  );
}
