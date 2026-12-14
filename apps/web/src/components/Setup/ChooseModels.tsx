import { useState } from 'react';
import type { MinimalProvider } from '@/lib/models/types';
import ModelSelect from '../Settings/Sections/Models/ModelSelect';
import { selectModel } from '@/lib/config/openai';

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
    const form = new FormData(e.currentTarget);
    const [providerId, key] = String(form.get('chat')).split('/');
    const model = selectModel(providers, { providerId, key });
    if (!model) return setError('请选择有效的 OpenAI 聊天模型。');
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
    <form onSubmit={choose} className="space-y-5">
      <h2 className="text-lg font-medium">确认 OpenAI 模型</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {setup
          ? '下列模型仅通过 OpenAI 官方接口使用。'
          : '之前的选择已失效，或当前有多个 OpenAI 连接。请确认后再继续使用。'}
      </p>
      <ModelSelect providers={providers} />
      {error && (
        <p role="alert" className="text-sm text-rose-500">
          {error}
        </p>
      )}
      <button
        disabled={busy}
        type="submit"
        className="rounded-lg bg-sky-600 px-4 py-2.5 text-sm text-white hover:bg-sky-700 disabled:opacity-60"
      >
        确认并继续
      </button>
    </form>
  );
}
