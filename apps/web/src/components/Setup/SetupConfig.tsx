import QuickConnect from './QuickConnect';
import ChooseModels from './ChooseModels';
import type { MinimalProvider } from '@/lib/models/types';
import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';

const ChartGallery = dynamic(() => import('../ChartGallery'));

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
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 text-slate-900 dark:text-slate-100">
      <div className="rounded-xl border border-light-200 bg-light-primary p-5 shadow-sm dark:border-dark-200 dark:bg-dark-primary sm:p-8">
        <header className="mb-6 border-b border-light-200 pb-5 dark:border-dark-200">
          <h1 className="font-medium">Vane · 连接 OpenAI</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            问答和研究仅使用 OpenAI
            官方接口。旧版第三方连接已停用，原始配置仍保留在本机。
          </p>
        </header>
        {error ? (
          <p role="alert">配置读取失败，请检查服务并刷新页面。</p>
        ) : !providers ? (
          <p role="status">正在读取配置…</p>
        ) : providers.length ? (
          <ChooseModels providers={providers} setup />
        ) : (
          <>
            <QuickConnect />
            <ChartGallery />
          </>
        )}
      </div>
    </div>
  );
}
