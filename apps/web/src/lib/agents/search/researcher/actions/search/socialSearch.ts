import z from 'zod';
import type { ResearchAction } from '../../../types';
import type { ResearchBlock } from '@/lib/types';
import { executeSearch } from './baseSearch';

const schema = z.object({
  queries: z.array(z.string()).describe('List of social search queries'),
});

const socialSearchAction: ResearchAction<typeof schema> = {
  name: 'social_search',
  schema: schema,
  getToolDescription: () =>
    "Use this tool to perform social media searches for relevant posts, discussions, and trends related to the user's query. Provide a list of concise search queries that will help gather comprehensive social media information on the topic at hand.",
  enabled: (config) =>
    config.sources.includes('discussions') &&
    config.classification.classification.skipSearch === false &&
    (config.sources.length === 1 ||
      config.classification.classification.discussionSearch),
  execute: async (input, additionalConfig) => {
    const researchBlock = additionalConfig.session.getBlock(
      additionalConfig.researchBlockId,
    ) as ResearchBlock | undefined;

    if (!researchBlock) throw new Error('Failed to retrieve research block');

    const results = await executeSearch({
      mode: additionalConfig.mode,
      report: additionalConfig.report,
      queries: input.queries.map((q: string) => q + ' site:reddit.com'),
      researchBlock: researchBlock,
      session: additionalConfig.session,
    });

    return {
      type: 'search_results',
      results: results,
    };
  },
};

export default socialSearchAction;
