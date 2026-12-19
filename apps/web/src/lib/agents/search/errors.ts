import { ModelConfigError } from '../../config/openai.ts';

// Do not expose upstream error bodies. They can contain credentials or user text.
const failures = new Map([
  [
    'Invalid upload evidence decision',
    'OpenAI 返回的附件证据判断无法与原文核对，已停止本次检索。',
  ],
  ['Invalid upload selection', '请选择一至八个有效的附件。'],
  ['Superseded chat session', '这条回答已被新的生成请求替换。'],
  ['Report generation incomplete', '模型未返回完整章节，未通过报告验收。'],
  [
    'Report verification failed',
    '报告未通过章节、引文或数据核验，请检查资料能否支持所需结论。',
  ],
  [
    'Answer verification failed',
    '回答未通过引文或数据核验，请补充可核对的原文。',
  ],
  ['Empty model response', 'OpenAI 未返回有效正文。'],
  ['OpenAI refusal', 'OpenAI 拒绝了本次请求。'],
  ['Incomplete OpenAI response', 'OpenAI 输出中断或不完整，请重试。'],
  ['Invalid OpenAI stream', 'OpenAI 输出流异常，未保存为完整回答。'],
  [
    'No readable research evidence',
    '没有取得足以支持本次调研的原文，请检查资料、网址或检索范围。',
  ],
  [
    'No enabled research source',
    '没有符合要求的来源，请选择检索范围或上传指定资料。',
  ],
  ['Invalid research plan', '调研计划或章节证据核验未通过。'],
  ['Invalid research action', '模型未能给出有效的调研工具调用。'],
  [
    'Incomplete research tool response',
    'OpenAI 工具调用不完整，已停止本次调研。',
  ],
  ['Unreadable upload index', '附件缺失或索引损坏，请重新上传。'],
  [
    'OpenAI vision failed',
    'OpenAI 视觉识别未完成，请检查视觉模型配置、配额或网络。',
  ],
  ['Widget data unavailable', '未能获取请求的实时数据，请核对查询对象后重试。'],
]);

export function searchError(error: unknown) {
  if (error instanceof ModelConfigError) return error.message;
  if (
    error instanceof Error &&
    error.message === 'Invalid research plan' &&
    'stage' in error &&
    (error.stage === 'report.editor' ||
      error.stage === 'report.editor.corrections')
  )
    return '全文审稿未能核对正文位置或引用依据，报告尚未发布。';
  const status = (error as { status?: number })?.status;
  if (status === 401 || status === 403)
    return 'OpenAI 鉴权失败，请检查密钥和模型权限。';
  if (status === 402) return 'OpenAI 账户余额不足，请检查可用额度。';
  if (status === 404) return '找不到指定的 OpenAI 模型，请检查模型 ID。';
  if (status === 429)
    return 'OpenAI 请求过于频繁或额度不足，请检查配额并稍后重试。';
  if (error instanceof Error) {
    if (error.message.startsWith('Invalid timeout setting: VANE_'))
      return '等待时长配置无效，请检查服务端的 VANE_*_TIMEOUT_MS 正整数设置。';
    if (error.message === 'SearXNG search timed out')
      return '搜索服务等待超时，请检查搜索服务连接或延长 VANE_SEARCH_TIMEOUT_MS。';
    if (
      error.name === 'APIConnectionTimeoutError' ||
      error.constructor.name === 'APIConnectionTimeoutError'
    )
      return 'OpenAI 请求超时，已停止本次生成。可检查网络或延长 VANE_MODEL_TIMEOUT_MS。';
    if (error.message.startsWith('SearXNG'))
      return '搜索服务暂不可用，请检查 SearXNG 地址和 JSON 搜索设置。';
    const message = failures.get(error.message);
    if (message) return message;
  }
  return '请求失败，请检查网络、可用证据及 OpenAI 模型的工具调用和结构化输出支持。';
}

export function requestError(error: unknown) {
  return Response.json(
    { message: searchError(error) },
    { status: error instanceof ModelConfigError ? 400 : 502 },
  );
}
