import { ModelConfigError } from '../../config/openai.ts';
import { IncompletePdfReading } from '../../utils/pdfEvidence.ts';

// Reject the entire request before any tool call. A partial reading could
// otherwise appear to represent every document specified by the user.
export function checkedLinks(links: string[], enabled: boolean, limit: number) {
  if (links.length && !enabled)
    throw new ModelConfigError('本次任务未启用网页访问，无法读取指定链接。');
  if (links.length > limit)
    throw new ModelConfigError(
      '本次任务最多可读取 ' +
        limit +
        ' 条指定链接，已收到 ' +
        links.length +
        ' 条，请分批提交。',
    );
  return links;
}

// Do not expose upstream error bodies. They can contain credentials or user text.
const failures = new Map([
  ['Invalid upload selection', '请选择一至八个有效的附件。'],
  ['Superseded chat session', '这条回答已被新的生成请求替换。'],
  [
    'Report context exhausted',
    '研究请求或已有材料超出所选模型的上下文窗口，请缩小范围或使用上下文更长的模型。',
  ],
  ['Incomplete original coverage', '原文分块存在缺口，未将部分内容作为全文使用。'],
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
  ['Unreadable attachment', '附件缺失或原文校验失败，请重新上传。'],
  [
    'OpenAI vision failed',
    'OpenAI 视觉识别未完成，请检查视觉模型配置、配额或网络。',
  ],
  [
    'Invalid scalar calculation',
    '无法得到有效的实数结果，请检查算式、取值范围和除数。',
  ],
  ['Widget data unavailable', '未能获取请求的实时数据，请核对查询对象后重试。'],
]);

export function searchError(error: unknown) {
  if (error instanceof ModelConfigError) return error.message;
  if (error instanceof IncompletePdfReading) return error.notice;
  if (
    error instanceof Error &&
    'finishReason' in error &&
    (error.finishReason === 'length' ||
      error.finishReason === 'max_output_tokens')
  )
    return '模型输出达到长度上限，未收到完整结果。请拆分任务或缩小本次研究范围。';
  if (
    error instanceof Error &&
    'stage' in error &&
    (error.message === 'Invalid research plan' ||
      error.stage === 'report.review')
  ) {
    if (error.stage === 'report.quantities')
      return '数量核验未能逐句定位数值、引文或问题原文，回答尚未通过审核。';
    if (error.stage === 'report.plan' || error.stage === 'report.agenda')
      return '调研计划未通过检查，请核对研究范围和章节要求。';
    if (error.stage === 'report.gaps' || error.stage === 'report.review')
      return '章节证据或反证未能与来源逐项对应，调研尚未完成。';
    if (error.stage === 'report.readWindows')
      return '未能逐块确认所有原文的阅读范围和依据，调研尚未完成。';
    if (error.stage === 'research.intent')
      return '无法确认本次请求的来源限制与写作要求。';
    if (error.stage === 'report.logic.counters')
      return '反证原文、对应命题与正文处置未能逐条核实，报告尚未发布。';
    if (error.stage === 'report.logic.targets')
      return '未能逐项核对用户质疑、正文原句及对应命题，报告尚未发布。';
    if (
      error.stage === 'report.logic.read' ||
      error.stage === 'report.logic.test' ||
      error.stage === 'report.logic.isolate'
    )
      return '命题与证据方向未能完整核对，报告尚未发布。';
    if (error.stage === 'report.inference')
      return '推论复核未能把结论与所引证据对应，报告尚未发布。';
    if (
      error.stage === 'report.editor' ||
      error.stage === 'report.editor.corrections'
    )
      return '全文审稿未能核对正文位置或引用依据，报告尚未发布。';
  }
  if ((error as { code?: string })?.code === 'context_length_exceeded')
    return failures.get('Report context exhausted')!;
  const status = (error as { status?: number })?.status;
  if (status === 401 || status === 403)
    return 'OpenAI 鉴权失败，请检查密钥和模型权限。';
  if (status === 402) return 'OpenAI 账户余额不足，请检查可用额度。';
  if (status === 404) return '找不到指定的 OpenAI 模型，请检查模型 ID。';
  if (status === 524)
    return '模型网关等待响应超时，未收到完整结果。请稍后重试。';
  if (status === 429)
    return 'OpenAI 请求过于频繁或额度不足，请检查配额并稍后重试。';
  if (error instanceof Error) {
    if (error.message.startsWith('OPENAI_MODEL_CONTEXT_WINDOWS '))
      return '请检查服务端 OPENAI_MODEL_CONTEXT_WINDOWS 的模型与窗口配置。';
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
