import { useState } from 'react';
import ConnectionDialog from './ConnectionDialog';
import type {
  ConfigModelProvider,
  ModelProviderUISection,
} from '@/lib/config/types';
import type { ModelWithProvider } from '@/lib/models/types';
import { OPENAI_BASE_URL } from '@/lib/config/openai';
import { useChat } from '@/lib/hooks/useChat';
import ModelProvider from './ModelProvider';
import ModelSelect from './ModelSelect';

export default function Models({
  fields,
  values,
}: {
  fields: ModelProviderUISection[];
  values: ConfigModelProvider[];
}) {
  const [providers, setProviders] = useState(values);
  const { chatModelProvider, setChatModelProvider } = useChat();
  const save = (model: ModelWithProvider) => {
    localStorage.setItem('chatModelProviderId', model.providerId);
    localStorage.setItem('chatModelKey', model.key);
    setChatModelProvider(model);
  };
  return (
    <div className="flex-1 space-y-6 overflow-y-auto py-6">
      <div className="flex flex-col px-6 gap-y-4">
        <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          仅使用 OpenAI 官方接口 {OPENAI_BASE_URL}
          。模型请求失败时会报错，不会更换模型。
        </p>
        <ModelSelect
          providers={providers}
          value={chatModelProvider}
          onChange={save}
        />
      </div>
      <div className="border-t border-light-200 dark:border-dark-200" />
      <div className="flex items-center justify-between px-6">
        <p className="text-sm">OpenAI 连接</p>
        <ConnectionDialog
          fields={fields.find((f) => f.key === 'openai')?.fields ?? []}
          setProviders={setProviders}
        />
      </div>
      <div className="flex flex-col px-6 gap-y-4">
        {providers.map((provider) => (
          <ModelProvider
            key={provider.id}
            fields={fields.find((f) => f.key === 'openai')?.fields ?? []}
            modelProvider={provider}
            setProviders={setProviders}
          />
        ))}
      </div>
    </div>
  );
}
