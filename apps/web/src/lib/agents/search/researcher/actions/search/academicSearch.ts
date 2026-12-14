import z from 'zod';
import type { ResearchAction } from '../../../types';
import type { ResearchBlock } from '@/lib/types';
import { executeSearch } from './baseSearch';

const schema = z.object({
  queries: z.array(z.string()).describe('List of academic search queries'),
});

const academicSearchAction: ResearchAction<typeof schema> = {
  name: 'academic_search',
  schema: schema,
  getToolDescription: () =>
    "Use this tool to perform academic searches for scholarly articles, papers, and research studies relevant to the user's query. Provide a list of concise search queries that will help gather comprehensive academic information on the topic at hand.",
  enabled: (config) =>
    config.sources.includes('academic') &&
    config.classification.classification.skipSearch === false &&
    (config.sources.length === 1 ||
      config.classification.classification.academicSearch),
  execute: async (input, additionalConfig) => {
    const researchBlock = additionalConfig.session.getBlock(
      additionalConfig.researchBlockId,
    ) as ResearchBlock | undefined;

    if (!researchBlock) throw new Error('Failed to retrieve research block');

    const results = await executeSearch({
      mode: additionalConfig.mode,
      report: additionalConfig.report,
      queries: input.queries,
      researchBlock: researchBlock,
      session: additionalConfig.session,
      searchConfig: {
        engines: ['arxiv', 'google scholar', 'pubmed'],
      },
    });

    return {
      type: 'search_results',
      results: results,
    };
  },
};

export default academicSearchAction;
