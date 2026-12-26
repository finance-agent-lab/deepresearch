import type { SearchAgentInput } from './types';
import SessionManager from '@/lib/session';
import { gatherEvidence } from './research';
import {
  retryIdentity,
  takeInterrupted,
  rememberInterrupted,
} from './reportRetry.ts';
import { currentTraceId, traceEvent } from '@/lib/trace';
import { prepareAnswer } from './answer';
import type { ChatTurn } from '../../db/chatTurns';

class SearchAgent {
  async searchAsync(
    session: SessionManager,
    input: SearchAgentInput,
    turn: ChatTurn,
  ) {
    const identity = retryIdentity(input);
    const prior = turn.prior;
    const resumed = takeInterrupted(prior, identity);
    const draftState = resumed?.draft ?? { groups: [] };
    if (resumed && prior) {
      const blocks = prior.getAllBlocks().filter((b) => b.type === 'research');
      for (const block of blocks) session.emitBlock(structuredClone(block));
      traceEvent('report.resume', {
        previousSession: prior.id,
        evidenceTraceId: resumed.evidenceTraceId,
        evidenceSessionId: resumed.evidenceSessionId,
        groups: draftState.groups.length,
        queries: blocks.flatMap((b) =>
          b.data.subSteps.flatMap((s) =>
            s.type === 'searching' ? s.searching : [],
          ),
        ),
        sources: resumed.research.searchFindings.length,
        report: resumed.research.report,
      });
    }
    const { widgetOutputs, searchResults, intent } = resumed
      ? {
          widgetOutputs: [],
          searchResults: resumed.research,
          intent: resumed.research.report!.intent,
        }
      : await gatherEvidence(session, input);
    for (const output of widgetOutputs) {
      session.emitBlock({
        id: crypto.randomUUID(),
        type: 'widget',
        data: { widgetType: output.type, params: output.data },
      });
    }
    const sourceId = crypto.randomUUID();
    const publishSources = (
      data: NonNullable<typeof searchResults>['searchFindings'],
    ) => {
      // The writer appends originals and updates figure approvals in place.
      // Keep a separate metadata snapshot for reconnects and send only deltas.
      const prior = session.getBlock(sourceId);
      const snapshot = (s: (typeof data)[number]) => ({
        ...s,
        metadata: structuredClone(s.metadata),
      });
      if (!prior || prior.type !== 'source') {
        session.emitBlock({
          id: sourceId,
          type: 'source',
          ...(searchResults?.report && { requiresReview: true as const }),
          allowMedia:
            intent.policy === 'open' &&
            input.config.sources.includes('web') &&
            !input.config.fileIds.length,
          data: data.map(snapshot),
        });
        return;
      }
      const updates = [];
      for (const [i, s] of data.entries()) {
        const old = prior.data[i];
        if (!old) {
          updates.push({ op: 'add', path: '/data/-', value: snapshot(s) });
        } else if (
          JSON.stringify(old.metadata.verifiedFigures) !==
          JSON.stringify(s.metadata.verifiedFigures)
        ) {
          updates.push({
            op: 'add',
            path: '/data/' + i + '/metadata/verifiedFigures',
            value: structuredClone(s.metadata.verifiedFigures ?? []),
          });
        }
      }
      if (updates.length) session.updateBlock(sourceId, updates);
    };
    const { sources, answerStream } = prepareAnswer(
      {
        ...input,
        ...(identity && { draftState }),
        onReportSources: publishSources,
      },
      searchResults,
      widgetOutputs,
      intent,
    );
    if (searchResults || sources.length) {
      publishSources(sources);
    }
    session.emit('data', { type: 'researchComplete' });

    try {
      await session.streamText(answerStream);
    } catch (error) {
      const checkpoint = rememberInterrupted(
        session,
        identity,
        searchResults,
        draftState,
        error,
        resumed ? resumed.evidenceTraceId : currentTraceId(),
        resumed?.evidenceSessionId,
      );
      if (checkpoint) traceEvent('report.interrupted', checkpoint);
      throw error;
    }

    turn.complete();
    session.emit('end', {});
  }
}

export default SearchAgent;
