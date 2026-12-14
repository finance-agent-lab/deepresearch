import type { UIConfigField, ConfigModelProvider } from '@/lib/config/types';
import { ENV_PROVIDER_ID } from '@/lib/config/openai';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import AddModel from './AddModelDialog';
import ConnectionDialog from './ConnectionDialog';
import DeleteProvider from './DeleteProviderDialog';

export default function ModelProvider({
  modelProvider,
  setProviders,
  fields,
}: {
  modelProvider: ConfigModelProvider;
  fields: UIConfigField[];
  setProviders: React.Dispatch<React.SetStateAction<ConfigModelProvider[]>>;
}) {
  const { id, name } = modelProvider;
  const managed = id === ENV_PROVIDER_ID;
  async function remove(key: string) {
    try {
      const res = await fetch('/api/providers/' + id + '/models', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'chat', key }),
      });
      if (!res.ok) throw new Error();
      setProviders((list) =>
        list.map((p) =>
          p.id === id
            ? { ...p, chatModels: p.chatModels.filter((m) => m.key !== key) }
            : p,
        ),
      );
      window.dispatchEvent(new Event('vane:models'));
      toast.success('已移除模型。');
    } catch {
      toast.error('无法移除该模型。');
    }
  }
  return (
    <section className="rounded-lg border border-light-200 dark:border-dark-200">
      <header className="flex items-center justify-between border-b border-light-200 dark:border-dark-200 px-4 py-3">
        <h4 className="text-sm font-medium">{name}</h4>
        {!managed && (
          <div className="flex gap-1">
            <ConnectionDialog
              modelProvider={modelProvider}
              setProviders={setProviders}
              fields={fields}
            />
            <DeleteProvider
              modelProvider={modelProvider}
              setProviders={setProviders}
            />
          </div>
        )}
      </header>
      <div className="p-4 space-y-4">
        {managed && (
          <p className="text-xs text-slate-500">
            由服务端环境变量管理，修改后请重启服务。
          </p>
        )}
        <div className="space-y-2">
          <div className="flex justify-between text-xs">
            <p>聊天模型</p>
            {!managed && (
              <AddModel providerId={id} setProviders={setProviders} />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {modelProvider.chatModels.map((model) => (
              <span
                key={model.key}
                className="flex items-center gap-1 rounded-lg bg-light-secondary dark:bg-dark-secondary px-3 py-1.5 text-xs break-all"
              >
                {model.name !== model.key && model.name + ' · '}
                {model.key}
                {!managed && model.key !== modelProvider.config.chatModel && (
                  <button
                    aria-label={'移除 ' + model.key}
                    onClick={() => remove(model.key)}
                    className="hover:text-red-500"
                  >
                    <X size={12} />
                  </button>
                )}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
