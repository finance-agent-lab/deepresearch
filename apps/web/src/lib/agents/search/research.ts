import type SessionManager from '@/lib/session';
import type { ResearchIntent } from './reportIntent.ts';
import { resolveReportContext, reportQuestion } from './reportContext.ts';
import { classify } from './classifier';
import { researchReport } from './reportResearch';
import Researcher from './researcher';
import { ActionRegistry } from './researcher/actions';
import type { ResearcherOutput, SearchAgentInput, WidgetOutput } from './types';
import { WidgetExecutor } from './widgets';

// Chat and API must use the same research policy and the same source numbering.
export async function gatherEvidence(
  session: SessionManager,
  input: SearchAgentInput,
): Promise<{
  searchResults: ResearcherOutput | null;
  widgetOutputs: WidgetOutput[];
  intent: ResearchIntent;
}> {
  const { followUp } = input;
  const context = await resolveReportContext(input);
  const { intent: request, policy, history: chatHistory } = context;
  const config =
    request.excludeFiles || policy === 'links'
      ? { ...input.config, fileIds: [] }
      : input.config;
  if (
    (request.requireFiles && !config.fileIds.length) ||
    (request.approvedLinks.length > 0 && !config.sources.includes('web')) ||
    (policy === 'links' &&
      (!config.sources.includes('web') || !request.approvedLinks.length)) ||
    (request.requirePublic && !config.sources.length)
  )
    throw new Error('No enabled research source');
  if (config.deepResearch === true || request.report) {
    const question = reportQuestion({ followUp, chatHistory: context.history });
    const searchResults = await researchReport(
      session,
      { ...input, config },
      (researchBlockId, name, params) =>
        ActionRegistry.execute(name, params, {
          session,
          researchBlockId,
          question,
          report: true,
          fileIds: config.fileIds,
          mode: config.mode,
          llm: config.llm,
        }),
      context,
    );
    return { searchResults, widgetOutputs: [], intent: request };
  }
  const classification = await classify({
    chatHistory,
    enabledSources: policy === 'open' ? config.sources : [],
    query: followUp,
    llm: config.llm,
  });
  const intent = classification.classification;
  if (!request.allowCalculation) intent.showCalculationWidget = false;
  if (policy !== 'open' || !config.sources.includes('web')) {
    intent.showStockWidget = false;
    intent.showWeatherWidget = false;
  }
  const specifiedFiles =
    config.fileIds.length > 0 &&
    policy !== 'links' &&
    (intent.personalSearch || policy === 'local' || request.requireFiles);
  if (specifiedFiles) {
    intent.personalSearch = true;
    intent.showCalculationWidget = false;
  }
  const external =
    policy === 'links' ||
    (policy === 'open' &&
      (request.requirePublic || !!request.approvedLinks.length));
  if (policy === 'local' && !config.fileIds.length) intent.skipSearch = true;
  const widget =
    intent.showWeatherWidget ||
    intent.showStockWidget ||
    intent.showCalculationWidget;
  if (
    specifiedFiles ||
    external ||
    (!widget &&
      config.mode === 'quality' &&
      policy === 'open' &&
      config.sources.length)
  )
    intent.skipSearch = false;
  const [widgetOutputs, searchResults] = await Promise.all([
    WidgetExecutor.executeAll({
      classification,
      chatHistory,
      followUp,
      llm: config.llm,
    }),
    classification.classification.skipSearch
      ? null
      : new Researcher().research(session, {
          policy,
          requirePublic: request.requirePublic,
          approvedLinks: request.approvedLinks,
          chatHistory,
          followUp,
          classification,
          config,
        }),
  ]);
  if (widget && !widgetOutputs.length && !searchResults)
    throw new Error('No readable research evidence');
  return { searchResults, widgetOutputs, intent: request };
}
