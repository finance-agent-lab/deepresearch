import { useState, type ReactNode } from 'react';
import Image from 'next/image';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import type { MinimalProvider } from '@/lib/models/types';
import { selectModel } from '@/lib/config/openai';
import ModelSelect from '../Settings/Sections/Models/ModelSelect';
import ThemeToggle from '../theme/ThemeToggle';

export function SetupHeader({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <header className="mb-6 text-center">
      <div className="absolute right-4 top-4 sm:right-6 sm:top-6">
        <ThemeToggle />
      </div>
      <Image
        className="mx-auto mb-4"
        src="/swift.webp"
        width={96}
        height={64}
        unoptimized
        alt=""
      />
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm leading-6 text-neutral-500 dark:text-neutral-400">
        {children}
      </p>
    </header>
  );
}

export function SetupSubmit({
  busy,
  disabled,
  children,
  busyLabel,
}: {
  busy: boolean;
  disabled?: boolean;
  children: ReactNode;
  busyLabel: string;
}) {
  return (
    <button
      type="submit"
      disabled={busy || disabled}
      aria-busy={busy}
      className="flex w-full items-center justify-center gap-2 rounded-xl bg-neutral-900 px-4 py-3 text-sm font-medium text-white transition-colors enabled:hover:bg-neutral-700 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:enabled:hover:bg-neutral-200"
    >
      {busy ? (
        <>
          <LoaderCircle size={16} className="motion-safe:animate-spin" />
          {busyLabel}
        </>
      ) : (
        <>
          {children}
          <ArrowRight size={16} aria-hidden="true" />
        </>
      )}
    </button>
  );
}

export default function ChooseModels({
  providers,
  setup = false,
}: {
  providers: MinimalProvider[];
  setup?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const [providerId, key] = String(form.get('chat')).split('/');
    const model = selectModel(providers, { providerId, key });
    if (!model) return setError('请选择有效的 OpenAI 聊天模型。');
    setError('');
    setBusy(true);
    try {
      if (
        setup &&
        !(await fetch('/api/config/setup-complete', { method: 'POST' })).ok
      )
        throw new Error();
      localStorage.setItem('chatModelProviderId', model.providerId);
      localStorage.setItem('chatModelKey', model.key);
      window.location.reload();
    } catch {
      setError('无法保存模型选择，请检查服务与浏览器存储。');
      setBusy(false);
    }
  };
  return (
    <form onSubmit={choose}>
      <SetupHeader title="确认 OpenAI 模型">
        {setup
          ? 'Vane 将通过 OpenAI 官方接口使用所选模型。'
          : providers.length > 1
            ? '检测到多个 OpenAI 连接，请选择 Vane 使用的模型。'
            : '之前选择的模型已不可用，请重新选择。'}
      </SetupHeader>
      <fieldset disabled={busy} className="min-w-0 space-y-5">
        <ModelSelect providers={providers} />
        {error && (
          <p role="alert" className="text-sm text-rose-700 dark:text-rose-400">
            {error}
          </p>
        )}
        <SetupSubmit busy={busy} busyLabel="正在保存">
          确认并继续
        </SetupSubmit>
      </fieldset>
    </form>
  );
}
