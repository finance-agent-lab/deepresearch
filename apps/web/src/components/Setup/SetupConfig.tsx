import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { MinimalProvider } from '@/lib/models/types';
import QuickConnect from './QuickConnect';
import ChooseModels, { SetupHeader } from './ChooseModels';

export default function SetupConfig() {
  const [providers, setProviders] = useState<MinimalProvider[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/providers', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) setProviders(data.providers);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, []);

  if (!providers && !error)
    return (
      <div
        role="status"
        className="flex items-center gap-2 text-sm text-neutral-500 dark:text-neutral-400"
      >
        <LoaderCircle size={18} className="motion-safe:animate-spin" />
        正在读取配置…
      </div>
    );

  return (
    <div className="w-full px-4 py-16">
      <div className="mx-auto w-full max-w-md rounded-3xl border border-light-200 p-6 shadow-sm dark:border-dark-200 sm:p-8">
        {error ? (
          <>
            <SetupHeader title="无法读取配置">
              <span role="alert">请检查 Vane 服务是否正常运行，然后重试。</span>
            </SetupHeader>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full rounded-xl bg-neutral-900 px-4 py-3 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
            >
              重新加载
            </button>
          </>
        ) : providers?.length ? (
          <ChooseModels providers={providers} setup />
        ) : (
          <>
            <SetupHeader title="欢迎使用 Vane">
              连接 OpenAI，开始提问和研究。
            </SetupHeader>
            <QuickConnect />
          </>
        )}
      </div>
    </div>
  );
}
