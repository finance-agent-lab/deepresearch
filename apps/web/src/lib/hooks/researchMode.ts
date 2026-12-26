export type ResearchMode = 'speed' | 'balanced' | 'quality' | 'deepResearch';

export const defaultResearchMode: ResearchMode = 'deepResearch';

// Only an explicit mode flag changes the default research workflow.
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

// The server resolves natural language using the model, before any searches.
export function researchSourceError(
  mode: ResearchMode,
  sources: string[],
  fileCount: number,
) {
  if (
    mode === 'deepResearch' &&
    !fileCount &&
    !sources.some((s) => ['web', 'academic', 'discussions'].includes(s))
  )
    return '请先选择网页、学术或讨论来源，或添加研究附件。';
}
