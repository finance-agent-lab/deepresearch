import type { ConfigModelProvider, UIConfigField } from './types';
import type {
  Model,
  MinimalProvider,
  ModelWithProvider,
} from '../models/types';

// Shared by the server and setup UI. Do not read process.env in this module.
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_CHAT_MODEL = 'gpt-6.2-sol';
export const ENV_PROVIDER_ID = 'env-openai';

export class ModelConfigError extends Error {
  readonly status = 400;
}

export function assertOpenAIBaseURL(value: string) {
  if (
    typeof value !== 'string' ||
    ![OPENAI_BASE_URL, OPENAI_BASE_URL + '/'].includes(value.trim())
  )
    throw new ModelConfigError('仅支持 OpenAI 官方接口 ' + OPENAI_BASE_URL);
  return OPENAI_BASE_URL;
}

// The provider and exact configured ID are checked again on every load.
// A syntactically valid model still needs to be available to the account.
export function assertChatModel(value: string) {
  if (
    typeof value !== 'string' ||
    !/^(?:gpt-(?:[456](?:\.\d{1,2})?|4o)|o[134])(?:-(?:sol|pro|turbo|mini|nano|preview|high|chat|latest|deep-research|\d{4}-\d{2}-\d{2})){0,3}$/.test(
      value.trim(),
    )
  )
    throw new ModelConfigError('请填写支持的 OpenAI 聊天模型 ID。');
  return value.trim();
}

export function parseOpenAIConfig(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new ModelConfigError('缺少 OpenAI 配置。');
  const data = raw as Record<string, unknown>;
  if (
    Object.keys(data).some(
      (key) => !['apiKey', 'baseURL', 'chatModel'].includes(key),
    )
  )
    throw new ModelConfigError('OpenAI 配置包含不支持的字段。');
  if (
    typeof data.apiKey !== 'string' ||
    !/^[!-~]{1,4096}$/.test(data.apiKey.trim())
  )
    throw new ModelConfigError('请填写 OpenAI API Key。');
  const { baseURL = OPENAI_BASE_URL, chatModel = DEFAULT_CHAT_MODEL } = data;
  return {
    apiKey: data.apiKey.trim(),
    baseURL: assertOpenAIBaseURL(baseURL as string),
    chatModel: assertChatModel(chatModel as string),
  };
}

export type OpenAIConfig = ReturnType<typeof parseOpenAIConfig>;

export function environmentProvider(
  env: Record<string, string | undefined>,
): ConfigModelProvider | undefined {
  if (!env.OPENAI_API_KEY?.trim()) return;
  const config = parseOpenAIConfig({
    apiKey: env.OPENAI_API_KEY,
    baseURL: env.OPENAI_BASE_URL?.trim() || undefined,
    chatModel: env.OPENAI_CHAT_MODEL?.trim() || undefined,
  });
  return {
    id: ENV_PROVIDER_ID,
    type: 'openai',
    name: 'OpenAI (.env)',
    config,
    chatModels: [],
    hash: '',
  };
}

export function parseModel(type: 'chat', model: Model): Model {
  if (
    type !== 'chat' ||
    !model ||
    typeof model.name !== 'string' ||
    !model.name.trim() ||
    model.name.length > 120
  )
    throw new ModelConfigError('请检查模型类型和名称。');
  const key = assertChatModel(model.key);
  return { key, name: model.name.trim() };
}

// Credentials are eligible only when the full stored connection matches
// the current schema. Never infer a gateway or a model from a partial record.
export function activeStoredProvider(
  record: ConfigModelProvider,
): ConfigModelProvider | undefined {
  if (
    record?.type !== 'openai' ||
    typeof record.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,120}$/.test(record.id) ||
    record.id === ENV_PROVIDER_ID ||
    typeof record.name !== 'string' ||
    !record.config?.baseURL ||
    !record.config.chatModel ||
    !Array.isArray(record.chatModels) ||
    Object.keys(record).some(
      (key) =>
        !['id', 'type', 'name', 'config', 'chatModels', 'hash'].includes(key),
    )
  )
    return;
  try {
    const config = parseOpenAIConfig(record.config);
    const chatModels = record.chatModels.map((model) =>
      parseModel('chat', model),
    );
    if (
      new Set([config.chatModel, ...chatModels.map((m) => m.key)]).size !==
      chatModels.length + 1
    )
      return;
    return {
      id: record.id,
      type: 'openai',
      name: record.name,
      config,
      hash: '',
      chatModels,
    };
  } catch {
    return;
  }
}

export const openAIFields: UIConfigField[] = [
  {
    type: 'password',
    key: 'apiKey',
    name: 'OpenAI API Key',
    required: true,
    description: '仅向 OpenAI 官方接口发送请求',
    scope: 'server',
    env: 'OPENAI_API_KEY',
  },
  {
    type: 'string',
    key: 'chatModel',
    name: '聊天模型 ID',
    required: true,
    description: 'OpenAI 聊天模型',
    scope: 'server',
    env: 'OPENAI_CHAT_MODEL',
    default: DEFAULT_CHAT_MODEL,
  },
];

export function selectModel(
  providers: MinimalProvider[],
  saved: ModelWithProvider,
): ModelWithProvider | undefined {
  // Defaults are for first use only. Stale or incomplete saved selections
  // need explicit confirmation before another account or model can be used.
  if (!saved.providerId && !saved.key && providers.length === 1) {
    const p = providers[0];
    if (p.chatModels[0]) return { providerId: p.id, key: p.chatModels[0].key };
  }
  const provider = providers.find((p) => p.id === saved.providerId);
  if (provider?.chatModels.some((m) => m.key === saved.key)) return saved;
}
