import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import test from 'node:test';
import {
  OPENAI_BASE_URL,
  DEFAULT_CHAT_MODEL,
  ModelConfigError,
  activeStoredProvider,
  environmentProvider,
  parseOpenAIConfig,
  selectModel,
} from '../src/lib/config/openai.ts';

const apiKey = 'offline-fixture';
const baseURL = OPENAI_BASE_URL;

test('defaults and accepted models always target the canonical OpenAI API', () => {
  const config = parseOpenAIConfig({ apiKey });
  assert.deepEqual(config, {
    apiKey,
    baseURL: 'https://api.openai.com/v1',
    chatModel: 'gpt-6.2-sol',
  });
  assert.deepEqual(
    environmentProvider({
      OPENAI_API_KEY: apiKey,
      OPENAI_EMBEDDING_MODEL: 'ignored-old-id',
    }).config,
    config,
  );
  assert.equal(environmentProvider({}), undefined);
  assert.equal(
    parseOpenAIConfig({ apiKey, baseURL: baseURL + '/' }).baseURL,
    baseURL,
  );
  for (const bad of [
    'https://api.openai.com.example.org/v1',
    'http://api.openai.com/v1',
    'https://user@api.openai.com/v1',
    'https://api.openai.com:444/v1',
    baseURL + '/chat/completions',
    baseURL + '?key=invalid',
    baseURL + '#fragment',
    'http://localhost:1234/v1',
    'https://api.openai.com/v1/../v1',
  ]) {
    assert.throws(
      () =>
        environmentProvider({ OPENAI_API_KEY: apiKey, OPENAI_BASE_URL: bad }),
      ModelConfigError,
    );
  }
  for (const values of [
    { apiKey: '' },
    { apiKey: 'line\nbreak' },
    { chatModel: 'qwen-plus' },
    { embeddingModel: 'vane:keywords' },
    { chatModel: 'text-embedding-3-small' },
    { embeddingModel: 'text-embedding-3-small' },
    { embeddingModel: null },
    { chatModel: null },
    { baseURL: null },
    { provider: 'lmstudio' },
    { baseUrl: 'https://example.org/v1' },
  ])
    assert.throws(
      () => parseOpenAIConfig({ apiKey, ...values }),
      ModelConfigError,
    );
});

test('old connections and keys are quarantined without changing the source records', () => {
  const legacy = {
    type: 'openai',
    name: 'Old',
    id: 'legacy',
    config: {
      apiKey,
      baseURL,
      chatModel: 'gpt-4o',
      embeddingModel: 'vane:keywords',
    },
    chatModels: [
      { key: 'gpt-4o', name: 'A' },
      { key: 'other', name: 'B' },
    ],
    embeddingModels: [{ key: 'vane:keywords', name: 'C' }],
  };
  const before = structuredClone(legacy);
  assert.equal(activeStoredProvider(legacy), undefined);
  const record = {
    type: 'openai',
    name: '新连接',
    id: 'current',
    config: { apiKey, baseURL, chatModel: 'gpt-4o' },
    chatModels: [{ key: 'gpt-4.1', name: 'A' }],
    hash: '',
  };
  assert.deepEqual(activeStoredProvider(record), record);
  for (const change of [
    { type: 'lmstudio' },
    { id: 'env-openai' },
    { config: { apiKey } },
    { config: { ...record.config, baseURL: 'https://old.invalid/v1' } },
    { config: { apiKey, baseURL, chatModel: 'vane:keywords' } },
    { config: legacy.config },
    { embeddingModels: [] },
    { chatModels: [{ key: 'gpt-4o', name: 'Duplicate' }] },
  ])
    assert.equal(activeStoredProvider({ ...record, ...change }), undefined);
  assert.deepEqual(legacy, before);
});

test('stale browser selections never pick a different model or account', () => {
  const first = {
    id: 'env-openai',
    chatModels: [{ key: DEFAULT_CHAT_MODEL }],
  };
  const empty = { providerId: '', key: '' };
  const selected = { providerId: first.id, key: DEFAULT_CHAT_MODEL };
  assert.deepEqual(selectModel([first], empty), selected);
  assert.equal(
    selectModel([first], {
      providerId: first.id,
      key: 'vane:keywords',
    }),
    undefined,
  );
  assert.equal(
    selectModel([first], { providerId: 'removed', key: selected.key }),
    undefined,
  );
  assert.equal(
    selectModel([first], { providerId: first.id, key: '' }),
    undefined,
  );
  const providers = [first, { ...first, id: 'another' }];
  assert.equal(selectModel(providers, empty), undefined);
  assert.deepEqual(selectModel(providers, selected), selected);
});

// The config singleton sees a private in-memory filesystem and an isolated
// environment. Neither real application data nor model endpoints are accessed.
test('setup, connection and model routes reject bad writes and never expose credentials', async (t) => {
  const original = process.env;
  process.env = { DATA_DIR: '/empty-test-directory' };
  const old = {
    id: 'old',
    type: 'lmstudio',
    name: 'old',
    config: { apiKey: 'legacy-secret' },
    hash: 'legacy-hash',
  };
  const disk = {
    version: 1,
    setupComplete: true,
    modelProviders: [old],
    search: { searxngURL: '' },
    preferences: {},
    personalization: {},
  };
  globalThis.testOpenAI = { disk, models: [] };
  const fixture = (source) => ({
    shortCircuit: true,
    url: 'data:text/javascript,' + encodeURIComponent(source),
  });
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier === 'fs' &&
        context.parentURL.endsWith('/lib/config/index.ts')
      )
        return fixture(`export default {
          mkdirSync(){}, existsSync(){return true},
          readFileSync(){return JSON.stringify(globalThis.testOpenAI.disk)},
          writeFileSync(path,data){this.pending=JSON.parse(data)},
          renameSync(){globalThis.testOpenAI.disk=this.pending}
        }`);
      if (specifier.endsWith('/openaiLLM'))
        return fixture(`export default class {
        constructor({baseURL,model}){globalThis.testOpenAI.models.push({baseURL,model})}
        async generateObject(){return {ok:!globalThis.testOpenAI.fail}}
      }`);
      if (specifier.startsWith('@/') || specifier.startsWith('.')) {
        const url = specifier.startsWith('@/')
          ? new URL('../src/' + specifier.slice(2), import.meta.url)
          : new URL(specifier, context.parentURL);
        if (url.href.startsWith(new URL('../src/', import.meta.url).href)) {
          for (const suffix of ['.ts', '/index.ts'])
            if (existsSync(new URL(url.href + suffix)))
              return next(url.href + suffix, context);
        }
      }
      return next(specifier, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    process.env = original;
    delete globalThis.testOpenAI;
  });
  const providers = await import('../src/app/api/providers/route.ts');
  const connections = await import('../src/app/api/providers/[id]/route.ts');
  const models = await import('../src/app/api/providers/[id]/models/route.ts');
  const connect = await import('../src/app/api/config/connect/route.ts');
  const setup = await import('../src/app/api/config/setup-complete/route.ts');
  const config = await import('../src/app/api/config/route.ts');
  const { default: Registry } = await import('../src/lib/models/registry.ts');
  const request = (body) =>
    new Request('https://offline.invalid', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  const context = (id) => ({ params: Promise.resolve({ id }) });
  assert.deepEqual(await (await providers.GET()).json(), { providers: [] });
  assert.equal((await setup.POST()).status, 400);
  assert.equal(
    (await connections.DELETE(request({}), context('old'))).status,
    400,
  );
  for (const type of ['lmstudio', 'anthropic', 'transformers', '__proto__'])
    assert.equal(
      (
        await providers.POST(
          request({ type, name: 'Invalid', config: { apiKey } }),
        )
      ).status,
      400,
    );
  const wrong = { apiKey, baseURL: 'https://api.openai.com.invalid/v1' };
  assert.equal((await connect.POST(request(wrong))).status, 400);
  assert.equal(
    (
      await providers.POST(
        request({ name: 'OpenAI', type: 'openai', config: wrong }),
      )
    ).status,
    400,
  );
  const retired = { apiKey, embeddingModel: 'text-embedding-3-small' };
  assert.equal((await connect.POST(request(retired))).status, 400);
  assert.equal(
    (await config.POST(request({ key: 'modelProviders', value: [retired] })))
      .status,
    400,
  );
  assert.equal(
    (
      await config.POST(
        request({
          key: 'search.searxngURL',
          value: 'https://offline.invalid',
          ...retired,
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await providers.POST(
        request({ type: 'openai', name: 'retired', config: retired }),
      )
    ).status,
    400,
  );
  assert.equal(globalThis.testOpenAI.models.length, 0);

  globalThis.testOpenAI.fail = true;
  assert.equal((await connect.POST(request({ apiKey }))).status, 502);
  assert.deepEqual(globalThis.testOpenAI.disk, disk);
  globalThis.testOpenAI.fail = false;
  globalThis.testOpenAI.models.length = 0;
  const created = await connect.POST(request({ apiKey }));
  assert.equal(created.status, 200);
  const result = await created.json();
  const { id, chat } = result;
  assert.deepEqual(result, { id, chat: DEFAULT_CHAT_MODEL });
  assert.deepEqual(globalThis.testOpenAI.models, [{ baseURL, model: chat }]);
  assert.equal(
    (
      await connections.PATCH(
        request({ name: 'retired', config: retired }),
        context(id),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await models.POST(
        request({
          type: 'embedding',
          name: 'retired',
          key: 'text-embedding-3-small',
        }),
        context(id),
      )
    ).status,
    400,
  );
  const registry = new Registry();
  await assert.rejects(registry.loadChatModel('old', chat), ModelConfigError);
  await assert.rejects(registry.loadChatModel(id, 'gpt-4o'), ModelConfigError);
  assert.equal('loadEmbeddingModel' in registry, false);
  await assert.rejects(
    registry.loadChatModel(id, 'text-embedding-3-small'),
    ModelConfigError,
  );
  assert.equal(
    (
      await models.POST(
        request({ type: 'embedding', key: 'vane:keywords', name: 'legacy' }),
        context(id),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await connections.PATCH(
        request({ name: 'updated', config: wrong }),
        context(id),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await connections.PATCH(
        request({
          name: 'updated',
          config: { apiKey: '', chatModel: 'gpt-4o' },
        }),
        context(id),
      )
    ).status,
    200,
  );
  await assert.rejects(registry.loadChatModel(id, chat), ModelConfigError);
  await registry.loadChatModel(id, 'gpt-4o');
  assert.equal(
    (
      await models.POST(
        request({ type: 'chat', key: chat, name: 'GPT' }),
        context(id),
      )
    ).status,
    200,
  );
  await registry.loadChatModel(id, chat);
  assert.equal(
    (await models.DELETE(request({ type: 'chat', key: chat }), context(id)))
      .status,
    200,
  );
  await assert.rejects(registry.loadChatModel(id, chat), ModelConfigError);
  for (const route of [providers, config]) {
    const result = await route.GET();
    assert.equal(result.status, 200);
    assert.doesNotMatch(
      await result.text(),
      /offline-fixture|legacy-secret|legacy-hash|lmstudio|vane:keywords|embedding/i,
    );
  }
  assert.doesNotMatch(
    JSON.stringify(globalThis.testOpenAI.disk.modelProviders[1]),
    /embedding/i,
  );
  assert.deepEqual(globalThis.testOpenAI.disk.modelProviders[0], old);
  assert.equal(
    globalThis.testOpenAI.disk.modelProviders[1].config.apiKey,
    apiKey,
  );
});
