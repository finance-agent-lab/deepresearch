import { isResearchReport, reportThread } from '../prompts/search/report.ts';

export type ResearchMode = 'speed' | 'balanced' | 'quality' | 'deepResearch';

export const defaultResearchMode: ResearchMode = 'deepResearch';

// Old API clients may explicitly request ordinary answers. A budget by
// itself must never silently turn a short topic into a quick answer.
export function resolveResearchMode(request: {
  deepResearch?: boolean;
  optimizationMode?: Exclude<ResearchMode, 'deepResearch'>;
}) {
  const deepResearch = request.deepResearch !== false;
  return {
    deepResearch,
    mode: deepResearch
      ? ('quality' as const)
      : (request.optimizationMode ?? 'speed'),
  };
}

export function restoredMode(mode: unknown): ResearchMode {
  return mode === 'deepResearch' || mode === 'quality' || mode === 'balanced'
    ? mode
    : 'speed';
}

export function researchRequest(mode: ResearchMode) {
  return {
    deepResearch: mode === 'deepResearch',
    optimizationMode: mode === 'deepResearch' ? 'quality' : mode,
  };
}

// Match the report researcher's source policy. Pasting a URL does not grant
// web access if the user has disabled that source.
export function researchSourceError(
  mode: ResearchMode,
  query: string,
  sources: string[],
  fileCount: number,
  earlier: string[] = [],
) {
  if (mode !== 'deepResearch' && !isResearchReport(query)) return;
  const { policy } = reportThread(query, earlier);
  if (policy === 'links') {
    if (!sources.includes('web')) return '仅研究指定链接需要启用网页来源。';
    if (!/https?:\/\/[^\s<>"，。；、）】)\]]+/i.test(query))
      return '请在本条问题中提供要研究的网页链接。';
    return;
  }
  if (fileCount > 0) return;
  if (policy === 'local') return '本次研究限定为本地资料，请先添加附件。';
  if (!sources.some((s) => ['web', 'academic', 'discussions'].includes(s)))
    return '请先选择网页、学术或讨论来源，或添加研究附件。';
}
