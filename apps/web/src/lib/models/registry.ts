import type { ConfigModelProvider } from '../config/types';
import {
  getConfiguredModelProviders,
  getConfiguredModelProviderById,
} from '../config/serverRegistry';
import { ENV_PROVIDER_ID, ModelConfigError } from '../config/openai';
import OpenAIProvider from './providers/openai';
import type { MinimalProvider, Model } from './types';
import configManager from '../config';

function configured(id: string) {
  const p = getConfiguredModelProviderById(id);
  if (!p || p.type !== 'openai')
    throw new ModelConfigError('请重新选择有效的 OpenAI 连接。');
  return p;
}

function connection(p: ConfigModelProvider) {
  return new OpenAIProvider(
    p.id,
    p.name,
    OpenAIProvider.parseAndValidate(p.config),
  );
}

async function withModels(p: ConfigModelProvider) {
  const list = await connection(p).getModelList();
  return { ...p, chatModels: list.chat };
}

class ModelRegistry {
  async getActiveProviders(): Promise<MinimalProvider[]> {
    return Promise.all(
      getConfiguredModelProviders().map(async (p) => {
        const { id, name, chatModels } = await withModels(p);
        return { id, name, chatModels };
      }),
    );
  }

  async loadChatModel(providerId: string, modelName: string) {
    return connection(configured(providerId)).loadChatModel(modelName);
  }

  async addProvider(type: string, name: string, config: unknown) {
    const p = configManager.addModelProvider(type, name, config);
    return withModels(configured(p.id));
  }

  async removeProvider(providerId: string) {
    configManager.removeModelProvider(providerId);
  }

  async updateProvider(providerId: string, name: string, raw: unknown) {
    const current = configured(providerId);
    if (
      providerId === ENV_PROVIDER_ID ||
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw)
    )
      throw new ModelConfigError('请检查 OpenAI 连接配置。');
    const patch = raw as Record<string, unknown>;
    const config = { ...current.config, ...patch };
    if (patch.apiKey === '') config.apiKey = current.config.apiKey;
    configManager.updateModelProvider(providerId, name, config);
    return withModels(configured(providerId));
  }

  async addProviderModel(id: string, type: 'chat', model: Model) {
    return configManager.addProviderModel(id, type, model);
  }

  async removeProviderModel(id: string, type: 'chat', modelKey: string) {
    configManager.removeProviderModel(id, type, modelKey);
  }
}

export default ModelRegistry;
