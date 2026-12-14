import path from 'node:path';
import fs from 'fs';
import type { Config, ConfigModelProvider, UIConfigSections } from './types';
import { hashObj } from '../utils/hash';
import {
  activeStoredProvider,
  environmentProvider,
  ModelConfigError,
  openAIFields,
  parseModel,
  parseOpenAIConfig,
} from './openai';
import type { Model } from '../models/types';

class ConfigManager {
  configPath: string = path.join(
    process.env.DATA_DIR || process.cwd(),
    '/data/config.json',
  );
  configVersion = 1;
  private envOpenAI?: ConfigModelProvider;
  private currentConfig: Config = {
    version: this.configVersion,
    setupComplete: false,
    preferences: {},
    personalization: {},
    modelProviders: [],
    search: {
      searxngURL: '',
    },
  };
  uiConfigSections: UIConfigSections = {
    preferences: [
      {
        name: 'Theme',
        key: 'theme',
        type: 'select',
        options: [
          {
            name: 'Light',
            value: 'light',
          },
          {
            name: 'Dark',
            value: 'dark',
          },
        ],
        required: false,
        description: 'Choose between light and dark layouts for the app.',
        default: 'dark',
        scope: 'client',
      },
      {
        name: 'Measurement Unit',
        key: 'measureUnit',
        type: 'select',
        options: [
          {
            name: 'Imperial',
            value: 'Imperial',
          },
          {
            name: 'Metric',
            value: 'Metric',
          },
        ],
        required: false,
        description: 'Choose between Metric  and Imperial measurement unit.',
        default: 'Metric',
        scope: 'client',
      },
      {
        name: 'Auto video & image search',
        key: 'autoMediaSearch',
        type: 'switch',
        required: false,
        description: 'Automatically search for relevant images and videos.',
        default: true,
        scope: 'client',
      },
      {
        name: 'Show weather widget',
        key: 'showWeatherWidget',
        type: 'switch',
        required: false,
        description: 'Display the weather card on the home screen.',
        default: true,
        scope: 'client',
      },
      {
        name: 'Show news widget',
        key: 'showNewsWidget',
        type: 'switch',
        required: false,
        description: 'Display the recent news card on the home screen.',
        default: true,
        scope: 'client',
      },
    ],
    personalization: [
      {
        name: 'System Instructions',
        key: 'systemInstructions',
        type: 'textarea',
        required: false,
        description: 'Add custom behavior or tone for the model.',
        placeholder:
          'e.g., "Respond in a friendly and concise tone" or "Use British English and format answers as bullet points."',
        scope: 'client',
      },
    ],
    modelProviders: [],
    search: [
      {
        name: 'SearXNG URL',
        key: 'searxngURL',
        type: 'string',
        required: false,
        description: 'The URL of your SearXNG instance',
        placeholder: 'http://localhost:4000',
        default: '',
        scope: 'server',
        env: 'SEARXNG_API_URL',
      },
    ],
  };

  constructor() {
    this.initialize();
  }

  private initialize() {
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    this.initializeConfig();
    this.initializeFromEnv();
  }

  private saveConfig() {
    const temp = this.configPath + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.currentConfig, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(temp, this.configPath);
  }

  private initializeConfig() {
    const exists = fs.existsSync(this.configPath);
    if (!exists) {
      fs.writeFileSync(
        this.configPath,
        JSON.stringify(this.currentConfig, null, 2),
      );
    } else {
      try {
        this.currentConfig = JSON.parse(
          fs.readFileSync(this.configPath, 'utf-8'),
        );
      } catch (err) {
        if (err instanceof SyntaxError) {
          throw new Error(
            `Invalid JSON in ${this.configPath}. Repair it before starting Vane.`,
          );
        } else {
          throw err;
        }
      }

      this.currentConfig = this.migrateConfig(this.currentConfig);
    }
  }

  private migrateConfig(config: Config): Config {
    /* TODO: Add migrations */
    return config;
  }

  private initializeFromEnv() {
    this.uiConfigSections.modelProviders = [
      { name: 'OpenAI', key: 'openai', fields: openAIFields },
    ];
    this.envOpenAI = environmentProvider(process.env);
  }

  // Provider writes must use the validated provider methods below.
  public getConfig(key: 'search.searxngURL', defaultValue = '') {
    return key === 'search.searxngURL'
      ? (this.currentConfig.search.searxngURL ?? defaultValue)
      : defaultValue;
  }

  public updateConfig(key: 'search.searxngURL', value: string) {
    if (
      key !== 'search.searxngURL' ||
      typeof value !== 'string' ||
      !URL.canParse(value) ||
      !/^https?:\/\//i.test(value)
    )
      throw new ModelConfigError('请检查搜索服务地址。');
    this.currentConfig.search.searxngURL = value;
    this.saveConfig();
  }

  private stored(id: string) {
    const provider = this.currentConfig.modelProviders.find(
      (p) => p?.id === id,
    );
    if (!provider || !activeStoredProvider(provider))
      throw new ModelConfigError('此 OpenAI 连接不存在或由环境变量管理。');
    return provider;
  }

  private name(value: string) {
    if (typeof value !== 'string' || !value.trim() || value.length > 120)
      throw new ModelConfigError('请填写 OpenAI 连接名称。');
    return value.trim();
  }

  public addModelProvider(type: string, name: string, raw: unknown) {
    if (type !== 'openai') throw new ModelConfigError('仅支持 OpenAI。');
    const config = parseOpenAIConfig(raw);
    const provider: ConfigModelProvider = {
      id: crypto.randomUUID(),
      name: this.name(name),
      type,
      config,
      chatModels: [],
      hash: hashObj(config),
    };
    this.currentConfig.modelProviders.push(provider);
    this.saveConfig();
    return provider;
  }

  public removeModelProvider(id: string) {
    const provider = this.stored(id);
    this.currentConfig.modelProviders =
      this.currentConfig.modelProviders.filter((p) => p !== provider);
    this.saveConfig();
  }

  public updateModelProvider(id: string, name: string, raw: unknown) {
    const provider = this.stored(id);
    const config = parseOpenAIConfig(raw);
    provider.name = this.name(name);
    // Existing files may carry retired fields. Keep them on disk only.
    provider.config = { ...provider.config, ...config };
    provider.hash = hashObj(provider.config);
    this.saveConfig();
    return provider;
  }

  public addProviderModel(id: string, type: 'chat', raw: Model) {
    const provider = this.stored(id);
    const model = parseModel(type, raw);
    const current = activeStoredProvider(provider)!;
    if (
      current.config.chatModel === model.key ||
      current.chatModels.some((m) => m.key === model.key)
    )
      throw new ModelConfigError('模型 ID 已存在。');
    provider.chatModels.push(model);
    this.saveConfig();
    return model;
  }

  public removeProviderModel(id: string, type: 'chat', key: string) {
    const provider = this.stored(id);
    const model = parseModel(type, { key, name: key });
    if (!provider.chatModels.some((m) => m.key === model.key))
      throw new ModelConfigError('只能移除已添加的额外模型。');
    provider.chatModels = provider.chatModels.filter(
      (m) => m.key !== model.key,
    );
    this.saveConfig();
  }

  public getModelProviders(): ConfigModelProvider[] {
    const stored = this.currentConfig.modelProviders
      .map(activeStoredProvider)
      .filter((p): p is ConfigModelProvider => !!p);
    return this.envOpenAI ? [this.envOpenAI, ...stored] : stored;
  }

  public isSetupComplete() {
    return (
      this.getModelProviders().length > 0 &&
      (this.currentConfig.setupComplete ||
        Boolean(
          this.envOpenAI &&
          (process.env.SEARXNG_API_URL || this.currentConfig.search.searxngURL),
        ))
    );
  }

  public markSetupComplete() {
    if (!this.getModelProviders().length)
      throw new ModelConfigError('请先配置 OpenAI 连接。');
    if (!this.currentConfig.setupComplete) {
      this.currentConfig.setupComplete = true;
    }

    this.saveConfig();
  }

  public getUIConfigSections(): UIConfigSections {
    return this.uiConfigSections;
  }

  public getCurrentConfig(): Config {
    const { version, preferences, personalization, search } =
      this.currentConfig;
    return {
      version,
      preferences: structuredClone(preferences),
      personalization: structuredClone(personalization),
      search: { searxngURL: process.env.SEARXNG_API_URL || search.searxngURL },
      setupComplete: this.isSetupComplete(),
      modelProviders: this.getModelProviders().map(publicProvider),
    };
  }
}

// Do not return provider secrets or their hashes to browser clients.
export function publicProvider(
  provider: ConfigModelProvider,
): ConfigModelProvider {
  const { baseURL, chatModel } = provider.config;
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    chatModels: provider.chatModels,
    config: { baseURL, chatModel },
    hash: '',
  };
}

const configManager = new ConfigManager();

export default configManager;
