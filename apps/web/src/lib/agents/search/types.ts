import type { ResearchDesign } from './reportDesign';
import type z from 'zod';
import type BaseLLM from '../../models/base/llm';
import type SessionManager from '@/lib/session';
import type { ChatTurnMessage, Chunk } from '@/lib/types';

export type SearchSources = 'web' | 'discussions' | 'academic';

export type ReportProgress = {
  stage: 'evidence' | 'figures' | 'draft' | 'rewrite' | 'review' | 'publish';
  group?: number;
  block?: number;
  blocks?: number;
  total: number;
};

export type SearchAgentConfig = {
  modelKey?: string;
  deepResearch?: boolean;
  sources: SearchSources[];
  fileIds: string[];
  llm: BaseLLM<any>;
  mode: 'speed' | 'balanced' | 'quality';
  systemInstructions: string;
};

export type SearchAgentInput = {
  onReportSources?: (sources: Chunk[]) => void;
  draftState?: import('./reportWriter').ReportDraftState;
  onReportProgress?: (progress: ReportProgress) => void;
  chatHistory: ChatTurnMessage[];
  followUp: string;
  config: SearchAgentConfig;
  chatId: string;
  messageId: string;
};

export type WidgetInput = {
  chatHistory: ChatTurnMessage[];
  followUp: string;
  classification: ClassifierOutput;
  llm: BaseLLM<any>;
};

export type Widget = {
  type: string;
  shouldExecute: (classification: ClassifierOutput) => boolean;
  execute: (input: WidgetInput) => Promise<WidgetOutput | void>;
};

export type WidgetOutput = {
  type: string;
  llmContext: string;
  data: any;
  source?: Chunk;
};

export type ClassifierInput = {
  llm: BaseLLM<any>;
  enabledSources: SearchSources[];
  query: string;
  chatHistory: ChatTurnMessage[];
};

export type ClassifierOutput = {
  classification: {
    skipSearch: boolean;
    personalSearch: boolean;
    academicSearch: boolean;
    discussionSearch: boolean;
    showWeatherWidget: boolean;
    showStockWidget: boolean;
    showCalculationWidget: boolean;
  };
  standaloneFollowUp: string;
};

export type AdditionalConfig = {
  llm: BaseLLM<any>;
  session: SessionManager;
  report?: boolean;
  question?: string;
};

export type ResearcherInput = {
  policy: 'open' | 'local' | 'links';
  requirePublic: boolean;
  approvedLinks: string[];
  chatHistory: ChatTurnMessage[];
  followUp: string;
  classification: ClassifierOutput;
  config: SearchAgentConfig;
};

export type SectionPassage = {
  sourceIndex: number;
  quote: string;
  page?: number;
  needsReview?: boolean;
  // A challenge is an instruction to re-evaluate a proposition. It does
  // not assign a direction to the source, even within the same chapter.
  challenge?: {
    question: string;
    scope: string;
    proposition?: string;
    historical?: boolean;
  };
};

export type SectionEvidence = {
  role?: import('./requestScope').RequestScope['headings'][number]['role'];
  section: string;
  gap: string;
  supporting: SectionPassage[];
  counter: SectionPassage[];
};

export type WritingScope = import('./reportIntent').ResearchIntent['writing'];
export type ResearcherOutput = {
  findings: ActionOutput[];
  searchFindings: Chunk[];
  report?: {
    sections: string[];
    limitations: string[];
    sectionEvidence?: SectionEvidence[];
    design?: ResearchDesign;
    intent: import('./reportIntent').ResearchIntent;
    analysis: import('./semanticCalculations').VerifiedAnalysis;
    questions?: import('./reportQuestions').QuestionState[];
    taskSections?: number[];
    taskChildren?: number[];
    taskEvidence?: import('./reportTasks').TaskEvidence[];
    challengeSections?: number[];
    challengeChildren?: number[];
    challengeEvidence?: import('./reportChallengeEvidence').ChallengeEvidence[];
  };
};

export type SearchActionOutput = {
  type: 'search_results';
  results: Chunk[];
};

export type DoneActionOutput = {
  type: 'done';
};

export type ActionOutput = SearchActionOutput | DoneActionOutput;

export interface ResearchAction<
  TSchema extends z.ZodObject<any> = z.ZodObject<any>,
> {
  name: string;
  schema: z.ZodObject<any>;
  getToolDescription: (config: { mode: SearchAgentConfig['mode'] }) => string;
  enabled: (config: {
    classification: ClassifierOutput;
    fileIds: string[];
    mode: SearchAgentConfig['mode'];
    sources: SearchSources[];
  }) => boolean;
  execute: (
    params: z.infer<TSchema>,
    additionalConfig: AdditionalConfig & {
      researchBlockId: string;
      fileIds: string[];
      mode: SearchAgentConfig['mode'];
    },
  ) => Promise<ActionOutput>;
}
