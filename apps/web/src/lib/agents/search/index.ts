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
import db from '@/lib/db';
import { messages } from '@/lib/db/schema';
import { and, eq, gt } from 'drizzle-orm';

class SearchAgent {
  async searchAsync(session: SessionManager, input: SearchAgentInput) {
    const createdAt = new Date(session.startedAt).toISOString();
    const optimizationMode = input.config.deepResearch
      ? ('deepResearch' as const)
      : input.config.mode;
    const exists = await db.query.messages.findFirst({
      where: and(
        eq(messages.chatId, input.chatId),
        eq(messages.messageId, input.messageId),
      ),
    });

    if (!exists) {
      await db.insert(messages).values({
        chatId: input.chatId,
        messageId: input.messageId,
        backendId: session.id,
        query: input.followUp,
        optimizationMode,
        createdAt,
        status: 'answering',
        responseBlocks: [],
      });
    } else {
      await db
        .delete(messages)
        .where(
          and(eq(messages.chatId, input.chatId), gt(messages.id, exists.id)),
        )
        .execute();
      await db
        .update(messages)
        .set({
          createdAt,
          status: 'answering',
          query: input.followUp,
          optimizationMode,
          errorMessage: null,
          backendId: session.id,
          responseBlocks: [],
        })
        .where(
          and(
            eq(messages.chatId, input.chatId),
            eq(messages.messageId, input.messageId),
          ),
        )
        .execute();
    }

    const identity = retryIdentity(input);
    const prior =
      exists?.status === 'error' && exists.backendId
        ? SessionManager.getSession(exists.backendId)
        : undefined;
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
    const { widgetOutputs, searchResults } = resumed
      ? { widgetOutputs: [], searchResults: resumed.research }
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
    ) => session.emitBlock({ id: sourceId, type: 'source', data: [...data] });
    const { sources, answerStream } = prepareAnswer(
      {
        ...input,
        ...(identity && { draftState }),
        onReportSources: publishSources,
      },
      searchResults,
      widgetOutputs,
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

    const commit = await db
      .update(messages)
      .set({
        status: 'completed',
        responseBlocks: session.getAllBlocks(),
      })
      .where(
        and(
          eq(messages.backendId, session.id),
          eq(messages.chatId, input.chatId),
          eq(messages.messageId, input.messageId),
        ),
      )
      .execute();
    if (!commit.changes) throw new Error('Superseded chat session');
    session.emit('end', {});
  }
}

export default SearchAgent;
