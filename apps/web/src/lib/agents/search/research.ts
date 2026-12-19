import type SessionManager from '@/lib/session';
import { isResearchReport, reportThread } from '@/lib/prompts/search/report';
import {
  reportContext,
  reportQuestion,
  userRequests,
} from './reportContext.ts';
import { classify } from './classifier';
import { recentHistory } from './evidence';
import { asksForWeb, researchReport, userLinks } from './reportResearch';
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
}> {
  const { config, followUp } = input;
  if (config.deepResearch === true || isResearchReport(followUp)) {
    const context = reportContext(input);
    const question = reportQuestion({ followUp, chatHistory: context.history });
    const searchResults = await researchReport(
      session,
      input,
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
    return { searchResults, widgetOutputs: [] };
  }
  // A prior answer may quote selected files verbatim. Only the user's own
  // context is suitable for planning subsequent searches over those files.
  const chatHistory = recentHistory(
    config.fileIds.length
      ? input.chatHistory.filter((message) => message.role === 'user')
      : input.chatHistory,
  );
  const { policy } = reportThread(followUp, userRequests(input.chatHistory));
  const attachment = /附件|上传的|这张图|截图|attached|uploaded/i.test(
    followUp,
  );
  if (
    policy === 'local' &&
    !config.fileIds.length &&
    (attachment ||
      /(?:仅|只).{0,18}(?:文件|文档|PDF|图片|照片|扫描件)|only .{0,25}(?:files?|documents?|pdfs?|images?|photos?|scans?)/i.test(
        followUp,
      ))
  )
    throw new Error('No enabled research source');
  const classification = await classify({
    chatHistory,
    enabledSources: policy === 'open' ? config.sources : [],
    query: followUp,
    llm: config.llm,
  });
  const intent = classification.classification;
  if (policy !== 'open' || !config.sources.includes('web')) {
    intent.showStockWidget = false;
    intent.showWeatherWidget = false;
  }
  const specifiedFiles =
    config.fileIds.length > 0 &&
    policy !== 'links' &&
    (intent.personalSearch || policy === 'local' || attachment);
  if (specifiedFiles) {
    intent.personalSearch = true;
    intent.showCalculationWidget = false;
  }
  const external =
    policy !== 'local' &&
    (policy === 'links' ||
      asksForWeb(followUp) ||
      !!userLinks(followUp).length ||
      /检索|搜索|查阅|调研|文献|引用来源|数据来源|最新|\b(?:search|research|cite|sources|latest)\b/i.test(
        followUp,
      ));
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
          chatHistory,
          followUp,
          classification,
          config,
        }),
  ]);
  if (widget && !widgetOutputs.length && !searchResults)
    throw new Error('No readable research evidence');
  return { searchResults, widgetOutputs };
}
