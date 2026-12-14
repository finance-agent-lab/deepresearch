import z from 'zod';
import type { ResearchAction } from '../../types';
import { uploadedEvidence } from '../../evidence';
import UploadStore from '@/lib/uploads/store';

const schema = z.object({
  queries: z
    .array(z.string())
    .describe(
      'A list of queries to search in user uploaded files. Can be a maximum of 3 queries.',
    ),
});

const description = `Search the user's uploaded files, including images, screenshots and scanned pages.
Use up to three relevant queries about the requested subject, diagram labels or table columns.
Passages marked 待核 are unverified transcriptions. Use original text for quantitative analysis.
Never use this tool to search the web.`;

const uploadsSearchAction: ResearchAction<typeof schema> = {
  name: 'uploads_search',
  enabled: (config) => config.fileIds.length > 0,
  schema,
  getToolDescription: () => description,
  execute: async (input, additionalConfig) => {
    const queries = [
      ...new Set(
        [input.queries]
          .flat()
          .filter((q) => typeof q === 'string' && q.trim())
          .map((q) => q.trim()),
      ),
    ].slice(0, 3);

    const researchBlock = additionalConfig.session.getBlock(
      additionalConfig.researchBlockId,
    );

    if (researchBlock && researchBlock.type === 'research') {
      researchBlock.data.subSteps.push({
        id: crypto.randomUUID(),
        type: 'upload_searching',
        queries,
      });

      additionalConfig.session.updateBlock(additionalConfig.researchBlockId, [
        {
          op: 'replace',
          path: '/data/subSteps',
          value: researchBlock.data.subSteps,
        },
      ]);
    }

    const uploadStore = new UploadStore({
      llm: additionalConfig.llm,
      fileIds: additionalConfig.fileIds,
      question: additionalConfig.question,
      mode: additionalConfig.mode,
    });

    const results = await uploadStore.query(queries, 10);
    const filteredSearchResults = uploadedEvidence(results);

    if (researchBlock && researchBlock.type === 'research') {
      researchBlock.data.subSteps.push({
        id: crypto.randomUUID(),
        type: 'upload_search_results',
        results: filteredSearchResults,
      });

      additionalConfig.session.updateBlock(additionalConfig.researchBlockId, [
        {
          op: 'replace',
          path: '/data/subSteps',
          value: researchBlock.data.subSteps,
        },
      ]);
    }

    return {
      type: 'search_results',
      results: filteredSearchResults,
    };
  },
};

export default uploadsSearchAction;
