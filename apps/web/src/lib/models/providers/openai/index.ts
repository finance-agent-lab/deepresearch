import { getConfiguredModelProviderById } from '@/lib/config/serverRegistry';
import {
  assertChatModel,
  parseOpenAIConfig,
  openAIFields,
  ModelConfigError,
  type OpenAIConfig,
} from '@/lib/config/openai';
import BaseModelProvider from '../../base/provider';
import type { Model, ModelList } from '../../types';
import OpenAILLM from './openaiLLM';

class OpenAIProvider extends BaseModelProvider<OpenAIConfig> {
  static parseAndValidate = parseOpenAIConfig;
  static getProviderConfigFields = () => openAIFields;
  static getProviderMetadata = () => ({ key: 'openai', name: 'OpenAI' });

  async getDefaultModels(): Promise<ModelList> {
    const { chatModel } = this.config;
    return {
      chat: [{ key: chatModel, name: chatModel }],
    };
  }

  async getModelList(): Promise<ModelList> {
    const configured = getConfiguredModelProviderById(this.id);
    if (!configured) throw new ModelConfigError('未找到有效的 OpenAI 连接。');
    const defaults = await this.getDefaultModels();
    const list = (primary: Model[], more: Model[]) => [
      ...primary,
      ...more.filter((m) => m.key !== primary[0].key),
    ];
    return {
      chat: list(defaults.chat, configured.chatModels),
    };
  }

  async loadChatModel(key: string) {
    if (
      assertChatModel(key) !== key ||
      !(await this.getModelList()).chat.some((m) => m.key === key)
    )
      throw new ModelConfigError('请先配置所选的 OpenAI 聊天模型。');
    const { apiKey, baseURL } = this.config;
    return new OpenAILLM({ apiKey, baseURL, model: key });
  }
}

export default OpenAIProvider;
