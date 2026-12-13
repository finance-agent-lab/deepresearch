// Do not expose upstream error bodies. Providers sometimes echo the API key.
export function searchError(error: unknown) {
  const status = (error as { status?: number })?.status;
  if (status === 401 || status === 403)
    return '模型鉴权失败，请检查 API Key 和服务地址是否匹配。';
  if (status === 402) return '模型账户余额不足，请检查服务商的可用额度。';
  if (status === 404) return '找不到模型或接口，请检查 Base URL 和模型 ID。';
  if (status === 429)
    return '模型请求过于频繁或额度不足，请检查配额并稍后重试。';
  if (error instanceof Error && error.message.startsWith('SearXNG')) {
    return '搜索服务暂不可用，请检查 SearXNG 地址和 JSON 搜索设置。';
  }
  return '请求失败，请检查网络、模型 ID 及接口对 JSON 输出和工具调用的支持。';
}
