import z from 'zod';
import type { ResearchAction } from '../../../types';
import type { ResearchBlock } from '@/lib/types';
import { executeSearch } from './baseSearch';

const actionSchema = z.object({
  queries: z
    .array(z.string())
    .describe('An array of search queries to perform web searches for.'),
});

const webSearchAction: ResearchAction<typeof actionSchema> = {
  name: 'web_search',
  schema: actionSchema,
  getToolDescription: () =>
    'Search public web sources with up to three distinct queries. Prioritize primary documents and measured data.',
  enabled: (config) =>
    config.sources.includes('web') &&
    config.classification.classification.skipSearch === false,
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
    });

    return {
      type: 'search_results',
      results: results,
    };
  },
};

export default webSearchAction;
