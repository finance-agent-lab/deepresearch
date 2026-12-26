import { assertChatModel, ModelConfigError } from '../config/openai.ts';
import { tokenLength } from './tokenCount.ts';

// OpenAI API model cards. Snapshot IDs inherit their family's window unless
// the deployment pins that exact snapshot to a different value.
const windows = new Map<string, [number, number]>([
  ...['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.5', 'gpt-5.4'].map(
    (id): [string, [number, number]] => [id, [1050000, 128000]],
  ),
  ...[
    'gpt-5.4-mini',
    'gpt-5.2',
    'gpt-5.1',
    'gpt-5',
    'gpt-5-mini',
    'gpt-5-nano',
  ].map((id): [string, [number, number]] => [id, [400000, 128000]]),
  ['gpt-4.1', [1047576, 32768]],
  ['gpt-4o', [128000, 16384]],
  ['gpt-4o-mini', [128000, 16384]],
  ['o3', [200000, 100000]],
  ['gpt-4', [8192, 8192]],
]);

const familyId = (model: string) => model.replace(/-\d{4}-\d{2}-\d{2}$/, '');

// Apply the same effort to planning, structured checks, prose and tools.
// Leave non-reasoning models and unknown variants on their native interface.
export function researchEffort(model: string) {
  const family = familyId(model);
  return /^(?:gpt-6(?:\.[12])?-sol|gpt-5(?:\.[1245])?(?:-mini|-nano)?|o1|o3(?:-mini)?|o4-mini)$/.test(
    family,
  )
    ? ('high' as const)
    : undefined;
}

function tokenLimit(n: unknown): n is number {
  return (
    typeof n === 'number' &&
    Number.isSafeInteger(n) &&
    n > 0 &&
    n <= Number.MAX_SAFE_INTEGER / 4
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function configuredLimits(settings: string | undefined) {
  const limits = new Map<string, [number, number]>();
  if (settings === undefined || settings === '') return limits;
  try {
    const overrides: unknown = JSON.parse(settings);
    if (!object(overrides)) throw new Error();
    for (const [id, value] of Object.entries(overrides)) {
      if (assertChatModel(id) !== id) throw new Error();
      const known = windows.get(familyId(id));
      // A window-only deployment override can reuse a documented output
      // limit. It cannot establish the output capability of a new model.
      if (known && tokenLimit(value)) {
        limits.set(id, [value, Math.min(known[1], value)]);
        continue;
      }
      if (
        !object(value) ||
        Object.keys(value).length !== 2 ||
        !Object.hasOwn(value, 'windowTokens') ||
        !Object.hasOwn(value, 'maxOutput') ||
        !tokenLimit(value.windowTokens) ||
        !tokenLimit(value.maxOutput) ||
        value.maxOutput > value.windowTokens
      )
        throw new Error();
      limits.set(id, [value.windowTokens, value.maxOutput]);
    }
  } catch {
    throw new ModelConfigError(
      'OPENAI_MODEL_CONTEXT_WINDOWS 配置无效。请按模型 ID 设置正整数 windowTokens 和 maxOutput，输出上限不能大于窗口。仅内置型号可单独填写窗口数字。',
    );
  }
  return limits;
}

export function modelCapacity(
  model: string,
  settings = process.env.OPENAI_MODEL_CONTEXT_WINDOWS,
) {
  if (assertChatModel(model) !== model)
    throw new ModelConfigError('请检查 OpenAI 聊天模型 ID。');
  const family = familyId(model);
  const limits = configuredLimits(settings);
  const configured = limits.get(model) ?? limits.get(family);
  const capacity = configured ?? windows.get(family);
  if (!capacity)
    throw new ModelConfigError(
      'OPENAI_MODEL_CONTEXT_WINDOWS 缺少 ' +
        model +
        ' 的容量配置。请明确设置 windowTokens 和 maxOutput。',
    );
  const [windowTokens, maxOutput] = capacity;
  return {
    model,
    windowTokens,
    maxOutput,
    source: configured ? ('configured' as const) : ('catalog' as const),
    encoding:
      family === 'gpt-4' || family === 'gpt-4-turbo'
        ? ('cl100k_base' as const)
        : ('o200k_base' as const),
  };
}

export type Capacity = ReturnType<typeof modelCapacity>;

export function defaultOutputReserve({ maxOutput, windowTokens }: Capacity) {
  return Math.min(maxOutput, Math.ceil(windowTokens / 4));
}

type ModelRequest = {
  model: string;
  max_completion_tokens?: number | null;
  max_output_tokens?: number | null;
};

// Check the final request, including history, schemas and tool definitions.
// An output allowance is for planning only. Never alter the provider request.
export function fitsModelContext<T extends ModelRequest>(request: T) {
  const capacity = modelCapacity(request.model);
  const output =
    request.max_completion_tokens ??
    request.max_output_tokens ??
    defaultOutputReserve(capacity);
  if (!tokenLimit(output) || output > capacity.maxOutput) return false;
  const available = capacity.windowTokens - output;
  if (available <= 0) return false;
  const payload = JSON.stringify(request);
  // Byte-pair tokenization cannot produce more tokens than UTF-8 bytes.
  // Most requests fit without initializing an encoder or retokenizing.
  return (
    Buffer.byteLength(payload) <= available ||
    countTokens(payload, capacity) <= available
  );
}

export function assertModelContext<T extends ModelRequest>(request: T) {
  if (!fitsModelContext(request)) throw new Error('Report context exhausted');
}

export function countTokens(text: string, { encoding }: Capacity) {
  return tokenLength(text, encoding);
}
