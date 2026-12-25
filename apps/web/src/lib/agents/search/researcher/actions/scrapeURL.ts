import z from 'zod';
import { traceEvent } from '@/lib/trace';
import type { ResearchAction } from '../../types';
import Scraper from '@/lib/scraper';
import { readReportEvidence } from './search/originals.ts';
import {
  isWebUrl,
  readEvidence,
} from '@/lib/agents/search/researcher/actions/search/evidence';

const schema = z.object({
  urls: z.array(z.string()).describe('A list of URLs to scrape content from.'),
});

const actionDescription = `
Read up to three public HTTP(S) URLs explicitly supplied by the user.
Use this for questions about specific web pages, PDFs or images. Keep any visual or OCR passages marked 待核 separate from native text.
Never supply guessed URLs. If no readable content was returned, report that limitation.
`;

const scrapeURLAction: ResearchAction<typeof schema> = {
  name: 'scrape_url',
  schema,
  getToolDescription: () => actionDescription,
  enabled: ({ sources }) => sources.includes('web'),
  execute: async (params, config) => {
    const urls = [...new Set([params.urls].flat().filter(isWebUrl))].slice(
      0,
      3,
    );
    const budget = { speed: 3200, balanced: 5600, quality: 8500 }[config.mode];
    const started = Date.now();
    traceEvent('scrape.explicit', {
      researchBlockId: config.researchBlockId,
      urls,
      maxChars: budget,
    });
    const retain = config.report && config.mode === 'quality';
    const read = (target: string) =>
      Scraper.scrape(target, config.session, retain);
    const sources = await Promise.all(
      urls.map((url) => {
        const item = {
          content: '',
          metadata: { url, title: new URL(url).hostname },
        };
        return retain
          ? readReportEvidence(
              config.session,
              item,
              read,
              budget,
              config.question,
            )
          : readEvidence(item, read, budget, config.question);
      }),
    );
    const results = sources.filter((item) => !!item);
    traceEvent('scrape.explicit.results', {
      researchBlockId: config.researchBlockId,
      durationMs: Date.now() - started,
      skipped: urls.filter((_, i) => !sources[i]),
      results,
    });
    if (results.length) {
      config.session.recordResearchStep(config.researchBlockId, {
        id: crypto.randomUUID(),
        type: 'reading',
        reading: results.map(({ metadata }) => ({ metadata, content: '' })),
      });
    }
    return { type: 'search_results', results };
  },
};

export default scrapeURLAction;
