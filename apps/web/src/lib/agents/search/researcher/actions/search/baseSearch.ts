import { traceEvent } from '@/lib/trace';
import { bm25Scores } from '@/lib/retrieval/bm25';
import { searchSearxng, type SearxngSearchOptions } from '@/lib/searxng';
import type SessionManager from '@/lib/session';
import type { Chunk, ResearchBlock, ResearchBlockSubStep } from '@/lib/types';
import type { SearchAgentConfig } from '../../../types';
import Scraper from '@/lib/scraper';
import { readingStatus, readReportEvidence } from './originals.ts';
import {
  createDispatchFilter,
  statisticalReadingQuery,
  unusablePage,
} from './webQuality.ts';
import {
  isWebUrl,
  mixSources,
  rankSnippets,
  readEvidence,
  snippets,
  sourceKey,
} from './evidence';

type SearchInput = {
  queries: string[];
  mode: SearchAgentConfig['mode'];
  report?: boolean;
  searchConfig?: SearxngSearchOptions;
  researchBlock: ResearchBlock;
  session: SessionManager;
};

async function search(query: string, input: SearchInput, batchId: string) {
  const started = Date.now();
  const { results } = await searchSearxng(query, input.searchConfig);
  const items = snippets(query, results);
  traceEvent('search.candidates', { batchId, query, items });
  const scores = bm25Scores(
    query,
    items.map(({ metadata, content }) =>
      metadata.title === content ? content : metadata.title + ' ' + content,
    ),
  );
  const ranked = rankSnippets(items, scores, !!input.report);
  traceEvent('search.ranked', {
    batchId,
    query,
    durationMs: Date.now() - started,
    ranking: ranked.map((item) => {
      const index = items.indexOf(item);
      return {
        url: item.metadata.url,
        engineRank: index + 1,
        bm25: scores[index],
      };
    }),
  });
  return ranked;
}

export async function executeSearch(input: SearchInput): Promise<Chunk[]> {
  const { researchBlock, report, mode } = input;
  function record(step: ResearchBlockSubStep) {
    input.session.recordResearchStep(researchBlock.id, step);
  }

  const queries = [
    ...new Set(
      input.queries
        .filter((q) => typeof q === 'string' && q.trim())
        .map((q) => q.trim()),
    ),
  ].slice(0, 3);
  if (!queries.length) throw new Error('Invalid research action');
  const started = Date.now();
  const batchId = crypto.randomUUID();
  const prior = report
    ? researchBlock.data.subSteps.flatMap((step) =>
        step.type === 'searching' ? step.searching : [],
      )
    : [];
  traceEvent('search.batch', {
    batchId,
    researchBlockId: researchBlock.id,
    mode,
    report,
    queries,
  });
  record({ id: batchId, type: 'searching', searching: queries });

  // A provider or search service failure is different from an inaccessible
  // website. Only the latter can be replaced by reading the next ranked URL.
  const groups = await Promise.all(
    queries.map(async (query) => {
      try {
        return await search(query, input, batchId);
      } catch (error) {
        traceEvent('search.failure', {
          batchId,
          query,
          durationMs: Date.now() - started,
        });
        throw error;
      }
    }),
  );
  const readLimit = report
    ? { speed: 3, balanced: 5, quality: 6 }[mode]
    : { speed: 2, balanced: 3, quality: 4 }[mode];
  const known = new Set<string>();
  for (const step of researchBlock.data.subSteps) {
    if (step.type !== 'reading') continue;
    for (const item of step.reading) {
      if (isWebUrl(item.metadata.url)) known.add(sourceKey(item.metadata.url));
    }
  }
  const retain = report && mode === 'quality';
  const cached = new Set<string>();
  const eligible = retain
    ? groups.map((group) =>
        group.filter((item) => {
          const status = readingStatus(input.session, item);
          if (status === 'skip') return false;
          const key = sourceKey(item.metadata.url);
          if (status === 'cached') cached.add(key);
          if (status !== 'new') known.delete(key);
          return true;
        }),
      )
    : groups;
  // A cached reread costs no download and may yield no new passages. Do not
  // let it crowd out the original number of fallback URL candidates.
  let fresh = 0;
  const found = mixSources(
    eligible,
    readLimit * 2 + cached.size,
    known,
    report,
  ).filter(
    (item) =>
      cached.has(sourceKey(item.metadata.url)) || ++fresh <= readLimit * 2,
  );
  record({ id: crypto.randomUUID(), type: 'search_results', reading: found });
  traceEvent('search.selected', {
    batchId,
    durationMs: Date.now() - started,
    readLimit,
    sources: found.map((item) => item.metadata.url),
  });
  const budget = { speed: 1600, balanced: 2600, quality: 4000 }[mode];
  const excerpts: Chunk[] = [];
  const duplicate = createDispatchFilter();
  let cursor = 0;
  // Keep refilling empty report slots within the same bounded candidate pool.
  // A failure in the second wave does not exhaust the remaining candidates.
  for (
    let wave = 1;
    (retain || wave <= 2) &&
    cursor < found.length &&
    excerpts.length < readLimit;
    wave++
  ) {
    const targets = found.slice(cursor, cursor + readLimit - excerpts.length);
    cursor += targets.length;
    record({ id: crypto.randomUUID(), type: 'reading', reading: targets });
    const reads = await Promise.all(
      targets.map(async (item) => {
        const readStarted = Date.now();
        let reason: string | undefined;
        const readingQuery = prior.length
          ? statisticalReadingQuery(item.metadata, prior)
          : item.metadata.query;
        const read = (url: string) =>
          Scraper.scrape(url, input.session, retain);
        const failed = (failure: string) => {
          reason = failure;
        };
        const result = retain
          ? await readReportEvidence(
              input.session,
              item,
              read,
              budget,
              readingQuery,
              failed,
            )
          : await readEvidence(item, read, budget, readingQuery, failed);
        return {
          item,
          result,
          reason,
          readingQuery,
          durationMs: Date.now() - readStarted,
        };
      }),
    );
    // Decide in ranked order, not download order. A wrapper or a syndicated
    // copy leaves its slot open for another candidate in the next wave.
    for (const { item, result, reason, readingQuery, durationMs } of reads) {
      const skip =
        report && result
          ? ((retain ? undefined : unusablePage(result)) ??
            (duplicate(result) ? 'duplicate' : undefined))
          : reason;
      traceEvent('search.evidence', {
        batchId,
        wave,
        url: item.metadata.url,
        query: item.metadata.query,
        // A statistical release may need the series named in a previous
        // query. Record the exact local input so replays select the same rows.
        ...(readingQuery !== item.metadata.query && { readingQuery }),
        durationMs,
        cached: cached.has(sourceKey(item.metadata.url)),
        maxChars: budget,
        excerptCharacters: result?.content.length,
        reason: skip,
        result: skip ? undefined : result,
      });
      if (!skip && result) excerpts.push(result);
    }
  }
  traceEvent('search.batch.end', {
    batchId,
    attempted: cursor,
    remainingCandidates: found.length - cursor,
    readable: excerpts.length,
    durationMs: Date.now() - started,
  });
  return excerpts;
}
