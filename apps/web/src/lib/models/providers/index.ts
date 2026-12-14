import type { ModelProviderUISection } from '@/lib/config/types';
import { openAIFields } from '@/lib/config/openai';
import OpenAIProvider from './openai';

export const providers = { openai: OpenAIProvider } as const;

export const getModelProvidersUIConfigSection =
  (): ModelProviderUISection[] => [
    { name: 'OpenAI', key: 'openai', fields: openAIFields },
  ];
