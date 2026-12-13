import { useState } from 'react';
import { ArrowRight, Loader2, Search } from 'lucide-react';
import dynamic from 'next/dynamic';
import { cn } from '@/lib/utils';

const EChart = dynamic(() => import('../MessageRenderer/EChart'));

const presets = [
  {
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com',
    chatModel: 'deepseek-flash',
  },
  {
    name: '通义千问 · 北京',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-plus',
  },
  { name: '自定义接口', baseURL: '', chatModel: '' },
];

const field =
  'min-w-0 w-full text-sm px-3 py-2.5 rounded-lg border border-light-200 dark:border-dark-200 bg-transparent focus:outline-none focus:border-sky-500';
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
    <section className="mt-6 border-t border-light-200 dark:border-dark-200 pt-5 mb-6">
      <h3 className="font-medium text-sm">测试联网搜索</h3>
      <p className="mt-1 mb-3 text-xs text-slate-500 dark:text-slate-400">
        直接查询 SearXNG，按网站统计结果。此测试无需密钥，不调用聊天模型。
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
          className="flex shrink-0 items-center gap-1.5 text-sm border border-light-200 dark:border-dark-200 hover:text-sky-500 px-3 rounded-lg disabled:opacity-60"
        >
          {loading ? (
            <Loader2 size={15} className="animate-spin" />
          ) : (
            <Search size={15} />
          )}{' '}
          搜索
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-rose-500 mt-3">
          {error}
        </p>
      )}
      {sources.length > 0 && (
        <div className="mt-3">
          <p role="status" className="text-sm text-sky-600 dark:text-sky-400">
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
                <span className="text-slate-500 mr-2">{source.domain}</span>
                {source.title}
              </a>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export default function QuickConnect() {
  const [preset, setPreset] = useState(presets[0]);
  const [baseURL, setBaseURL] = useState(preset.baseURL);
  const [chatModel, setChatModel] = useState(preset.chatModel);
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
        body: JSON.stringify({ baseURL, chatModel, apiKey }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message);
        return;
      }
      for (const type of ['chat', 'embedding']) {
        localStorage.setItem(type + 'ModelProviderId', data.id);
        localStorage.setItem(type + 'ModelKey', data[type]);
      }
      setApiKey('');
      window.location.reload();
    } catch {
      setError('无法连接 Vane，请检查服务状态后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mx-auto max-w-4xl text-slate-900 dark:text-slate-100">
      <form onSubmit={connect}>
        <fieldset className="space-y-4" disabled={busy}>
          <div className="flex flex-wrap gap-2">
            {presets.map((p) => (
              <button
                type="button"
                key={p.name}
                aria-pressed={p === preset}
                onClick={() => {
                  if (p !== preset) setApiKey('');
                  setPreset(p);
                  setBaseURL(p.baseURL);
                  setChatModel(p.chatModel);
                  setError('');
                }}
                className={cn(
                  'rounded-lg px-3 py-2 text-xs border',
                  p === preset
                    ? 'bg-sky-500/10 border-sky-500/40 text-sky-700 dark:text-sky-400'
                    : 'border-light-200 dark:border-dark-200 hover:text-sky-500',
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
          <div className="grid sm:grid-cols-[1.4fr_1fr] gap-3">
            <label className="space-y-1.5 text-xs">
              Base URL
              <input
                className={field}
                type="url"
                placeholder="https://api.example.com/v1"
                required
                value={baseURL}
                onChange={(e) => {
                  setBaseURL(e.target.value);
                  setApiKey('');
                }}
              />
            </label>
            <label className="space-y-1.5 text-xs">
              聊天模型 ID
              <input
                className={field}
                required
                placeholder="服务商提供的模型 ID"
                value={chatModel}
                onChange={(e) => setChatModel(e.target.value)}
              />
            </label>
          </div>
          <div className="flex flex-wrap sm:flex-nowrap items-end gap-3">
            <label className="block w-full space-y-1.5 text-xs">
              API Key
              <input
                className={field}
                type="password"
                autoComplete="new-password"
                required
                placeholder="输入所选服务商的密钥"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className="flex shrink-0 gap-2 items-center justify-center w-full sm:w-auto bg-sky-600 hover:bg-sky-700 rounded-lg text-white text-sm px-4 py-2.5 disabled:opacity-60"
              disabled={
                !apiKey.trim() || !baseURL.trim() || !chatModel.trim() || busy
              }
            >
              {busy ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  正在验证
                </>
              ) : (
                <>
                  验证并进入 <ArrowRight size={16} />
                </>
              )}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            验证会向所选接口发送一条简短请求。通过后，密钥保存在本机
            data/config.json。也可通过 .env.local 配置。
          </p>
        </fieldset>
        {error && (
          <p className="mt-2 text-sm text-rose-500" role="alert">
            {error}
          </p>
        )}
      </form>
      <SearchPreview />
    </div>
  );
}
