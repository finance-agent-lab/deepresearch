import { useState } from 'react';
import { ChartCandlestick, LoaderCircle, Search, X } from 'lucide-react';
import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from '@headlessui/react';
import { SetupSubmit } from './ChooseModels';
import dynamic from 'next/dynamic';
import { DEFAULT_CHAT_MODEL, OPENAI_BASE_URL } from '@/lib/config/openai';

const ChartGallery = dynamic(() => import('../ChartGallery'));
const EChart = dynamic(() => import('../MessageRenderer/EChart'));

const field =
  'min-w-0 w-full rounded-xl border border-black/15 bg-transparent px-3 py-2.5 text-sm font-normal transition-colors placeholder:text-neutral-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/10 dark:border-white/20 dark:placeholder:text-neutral-400 dark:focus:border-blue-400';
type Source = { title: string; url: string; domain: string };

function SearchPreview() {
  const [query, setQuery] = useState('中国新能源汽车销量 2024 2025');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  async function search(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setSources([]);
    setError('');
    try {
      const res = await fetch('/api/search/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.message);
      else if (!data.sources.length)
        setError('没有找到网页，请换个关键词或稍后再试。');
      else setSources(data.sources);
    } catch {
      setError('无法连接搜索服务，请检查网络连接。');
    } finally {
      setLoading(false);
    }
  }
  const counts = new Map<string, number>();
  for (const { domain } of sources)
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 6);
  return (
    <section>
      <p className="mb-4 mt-2 text-sm leading-6 text-neutral-500 dark:text-neutral-400">
        直接查询 SearXNG，查看各网站的结果数量。无需 API
        Key，也不会调用聊天模型。
      </p>
      <form className="flex gap-2" onSubmit={search}>
        <input
          aria-label="测试关键词"
          className={field}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSources([]);
            setError('');
          }}
          maxLength={200}
          required
          disabled={loading}
        />
        <button
          disabled={loading || !query.trim()}
          type="submit"
          className="flex shrink-0 items-center gap-1.5 rounded-xl bg-neutral-900 px-3 text-sm text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          {loading ? (
            <LoaderCircle size={15} className="motion-safe:animate-spin" />
          ) : (
            <Search size={15} />
          )}{' '}
          搜索
        </button>
      </form>
      {error && (
        <p
          role="alert"
          className="text-sm text-rose-700 dark:text-rose-400 mt-3"
        >
          {error}
        </p>
      )}
      {sources.length > 0 && (
        <div className="mt-3">
          <p role="status" className="text-sm text-blue-700 dark:text-blue-400">
            找到 {sources.length} 个网页，来自 {counts.size} 个网站
          </p>
          {top.length >= 2 && (
            <EChart
              sources={[]}
              code={JSON.stringify({
                title: { text: '主要来源网站 · 网页数' },
                yAxis: { type: 'category', data: top.map(([name]) => name) },
                xAxis: { type: 'value', name: '篇' },
                series: [
                  {
                    type: 'bar',
                    name: '网页数',
                    data: top.map(([, count]) => count),
                  },
                ],
              })}
            />
          )}
          <div className="space-y-2 mt-3 max-h-40 overflow-auto">
            {sources.map((source) => (
              <a
                className="block text-sm truncate hover:underline"
                key={source.url}
                href={source.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="mr-2 text-neutral-500 dark:text-neutral-400">
                  {source.domain}
                </span>
                {source.title}
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function SetupPreview() {
  const [preview, setPreview] = useState<'search' | 'charts'>();
  const close = () => setPreview(undefined);
  return (
    <>
      <div className="mt-5 flex flex-wrap justify-center gap-x-4 border-t border-light-200 pt-3 text-[13px] text-neutral-600 dark:border-dark-200 dark:text-neutral-300">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setPreview('search')}
          className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-light-secondary dark:hover:bg-dark-secondary"
        >
          <Search size={15} />
          测试联网搜索
        </button>
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setPreview('charts')}
          className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-light-secondary dark:hover:bg-dark-secondary"
        >
          <ChartCandlestick size={15} />
          浏览图表库
        </button>
      </div>
      <Dialog open={!!preview} onClose={close} className="relative z-50">
        <DialogBackdrop className="fixed inset-0 bg-black/25 backdrop-blur-sm" />
        <div className="fixed inset-0 flex items-center justify-center p-3">
          <DialogPanel className="relative max-h-[90dvh] w-full max-w-4xl overflow-y-auto rounded-3xl border border-light-200 bg-light-primary p-5 shadow-xl dark:border-dark-200 dark:bg-dark-primary sm:p-7">
            <button
              type="button"
              aria-label="关闭"
              onClick={close}
              className="icon-button absolute right-3 top-3"
            >
              <X size={18} />
            </button>
            {preview === 'search' ? (
              <>
                <DialogTitle className="font-medium">测试联网搜索</DialogTitle>
                <SearchPreview />
              </>
            ) : (
              <>
                <DialogTitle className="sr-only">金融图表库</DialogTitle>
                <ChartGallery />
              </>
            )}
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
}

export default function QuickConnect() {
  const [chatModel, setChatModel] = useState(DEFAULT_CHAT_MODEL);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function connect(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/config/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatModel, apiKey }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message);
        return;
      }
      localStorage.setItem('chatModelProviderId', data.id);
      localStorage.setItem('chatModelKey', data.chat);
      setApiKey('');
      window.location.reload();
    } catch {
      setError('无法连接 Vane，请检查服务状态后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form onSubmit={connect}>
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          <label className="block space-y-2 text-sm font-medium">
            <span className="block">OpenAI API Key</span>
            <input
              className={field}
              type="password"
              autoComplete="new-password"
              required
              placeholder="输入 OpenAI API Key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
          <label className="block space-y-2 text-sm font-medium">
            <span className="block">聊天模型 ID</span>
            <input
              className={field}
              required
              autoCapitalize="off"
              spellCheck={false}
              value={chatModel}
              onChange={(e) => setChatModel(e.target.value)}
            />
          </label>
          <p className="text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            验证会向 OpenAI
            官方接口发送一次聊天请求，可能产生费用。通过后，密钥将保存在服务端{' '}
            <code>data/config.json</code>。
          </p>
          {error && (
            <p
              className="break-words text-sm text-rose-700 dark:text-rose-400"
              role="alert"
            >
              {error}
            </p>
          )}
          <SetupSubmit
            busy={busy}
            disabled={!apiKey.trim() || !chatModel.trim()}
            busyLabel="正在验证"
          >
            验证并进入
          </SetupSubmit>
        </fieldset>
      </form>
      <details className="mt-4 text-xs leading-5 text-neutral-500 dark:text-neutral-400">
        <summary className="w-fit cursor-pointer rounded hover:text-neutral-900 dark:hover:text-white">
          接口与配置说明
        </summary>
        <div className="mt-2 space-y-1 break-words">
          <p>
            仅支持 OpenAI 官方接口 <code>{OPENAI_BASE_URL}</code>。也可以通过{' '}
            <code>.env.local</code> 配置密钥和模型。
          </p>
          <p>旧版第三方连接已停用，原始配置仍保留在本机。</p>
        </div>
      </details>
      <SetupPreview />
    </>
  );
}
