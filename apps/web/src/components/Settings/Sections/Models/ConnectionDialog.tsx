import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { Loader2, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { ConfigModelProvider, UIConfigField } from '@/lib/config/types';

const inputClass =
  'mt-1 w-full rounded-lg border border-light-200 dark:border-dark-200 bg-transparent px-3 py-2.5 text-sm focus:border-sky-500 focus:outline-none';

export default function ConnectionDialog({
  fields,
  modelProvider,
  setProviders,
}: {
  fields: UIConfigField[];
  modelProvider?: ConfigModelProvider;
  setProviders: React.Dispatch<React.SetStateAction<ConfigModelProvider[]>>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const edit = !!modelProvider;
  const title = edit ? '编辑 OpenAI 连接' : '添加 OpenAI 连接';
  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const { name, ...config } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    setBusy(true);
    setError('');
    try {
      const response = await fetch(
        edit ? '/api/providers/' + modelProvider.id : '/api/providers',
        {
          method: edit ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            config,
            ...(edit ? {} : { type: 'openai' }),
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setError(data.message || '请检查连接配置。');
        return;
      }
      const saved: ConfigModelProvider = data.provider;
      setProviders((list) =>
        edit
          ? list.map((p) => (p.id === saved.id ? saved : p))
          : [...list, saved],
      );
      window.dispatchEvent(new Event('vane:models'));
      toast.success('已保存 OpenAI 连接。');
      setOpen(false);
    } catch {
      setError('无法保存连接，请检查服务状态。');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        title={title}
        aria-label={title}
        type="button"
        onClick={() => {
          setError('');
          setOpen(true);
        }}
        className="flex items-center gap-1 rounded-lg p-2 text-xs hover:bg-light-secondary dark:hover:bg-dark-secondary"
      >
        {edit ? (
          <Pencil size={14} />
        ) : (
          <>
            <Plus size={14} />
            添加连接
          </>
        )}
      </button>
      <Dialog
        open={open}
        onClose={() => {
          if (!busy) setOpen(false);
        }}
        className="relative z-[60]"
      >
        <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/30 backdrop-blur-sm">
          <DialogPanel className="w-full max-w-md rounded-xl max-h-[90dvh] overflow-y-auto bg-light-primary dark:bg-dark-primary border border-light-200 dark:border-dark-200 p-6">
            <DialogTitle className="font-medium">{title}</DialogTitle>
            <form onSubmit={save} className="mt-5 space-y-4 text-xs">
              <label className="block">
                连接名称
                <input
                  className={inputClass}
                  name="name"
                  required
                  maxLength={120}
                  defaultValue={modelProvider?.name}
                />
              </label>
              {fields.map((field) => {
                const secret = field.type === 'password';
                return (
                  <label key={field.key} className="block">
                    {field.name}
                    <input
                      className={inputClass}
                      name={field.key}
                      type={secret ? 'password' : 'text'}
                      required={field.required && !(secret && edit)}
                      autoComplete={secret ? 'new-password' : 'off'}
                      defaultValue={
                        secret
                          ? ''
                          : (modelProvider?.config[field.key] ??
                            field.default ??
                            '')
                      }
                      placeholder={
                        secret && edit ? '留空沿用现有密钥' : undefined
                      }
                    />
                  </label>
                );
              })}
              <p className="text-slate-500 dark:text-slate-400">
                密钥保存在服务端 data/config.json。保存时只检查格式，调用时由
                OpenAI 验证权限。
              </p>
              {error && (
                <p role="alert" className="text-rose-500">
                  {error}
                </p>
              )}
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-white hover:bg-sky-700"
                >
                  {busy && <Loader2 size={14} className="animate-spin" />}保存
                </button>
              </div>
            </form>
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
}
