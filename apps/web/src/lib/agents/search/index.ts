import { SearchAgentInput } from './types';
import SessionManager from '@/lib/session';
import { gatherEvidence } from './research';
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

    const { widgetOutputs, searchResults } = await gatherEvidence(
      session,
      input,
    );
    for (const output of widgetOutputs) {
      session.emitBlock({
        id: crypto.randomUUID(),
        type: 'widget',
        data: { widgetType: output.type, params: output.data },
      });
    }
    const { sources, answerStream } = prepareAnswer(
      input,
      searchResults,
      widgetOutputs,
    );
    if (searchResults || sources.length) {
      session.emitBlock({
        id: crypto.randomUUID(),
        type: 'source',
        data: sources,
      });
    }
    session.emit('data', { type: 'researchComplete' });

    await session.streamText(answerStream);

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
