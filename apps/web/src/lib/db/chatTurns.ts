import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { and, eq, gt, asc, desc } from 'drizzle-orm';
import type { ResearchMode } from '../hooks/researchMode';
import SessionManager from '../session.ts';
import { messages } from './schema.ts';
import { saveChat, type ChatSelection } from './saveChat.ts';

export class TurnConflict extends Error {
  constructor() {
    super('会话已更新或正在生成回答。请刷新后再试。');
  }
}

type Request = {
  chatId: string;
  messageId: string;
  content: string;
  replace?: { target: string; tail: string };
};
type Database = Pick<
  BetterSQLite3Database<typeof import('./schema')>,
  'transaction'
>;
// Keep the published row and subsequent turns readable until a replacement
// is fully verified. No SQLite locks are held across model calls.
export function beginTurn(
  db: Database,
  session: SessionManager,
  request: Request,
  optimizationMode: ResearchMode,
  selection: ChatSelection,
) {
  const { chatId, messageId, content, replace } = request;
  const chatRecord = { ...selection, id: chatId, title: content };
  const next = {
    backendId: session.id,
    createdAt: new Date(session.startedAt).toISOString(),
    optimizationMode,
  };
  const chat = eq(messages.chatId, chatId);
  const target = and(chat, eq(messages.messageId, messageId));
  const { previous, staged, tail } = db.transaction(
    (tx) => {
      const turns = tx
        .select({
          id: messages.id,
          messageId: messages.messageId,
          backendId: messages.backendId,
          status: messages.status,
          replacement: messages.replacement,
        })
        .from(messages)
        .where(chat)
        .orderBy(asc(messages.id))
        .all();
      const previous = turns.find((m) => m.messageId === messageId);
      const tail = turns.at(-1)?.backendId;
      // Message IDs are never an instruction to overwrite a completed answer.
      if (
        previous
          ? !replace ||
            replace.target !== previous.backendId ||
            replace.tail !== tail
          : !!replace
      )
        throw new TurnConflict();
      for (const m of turns) {
        const active =
          m.replacement?.backendId ??
          (m.status === 'answering' ? m.backendId : undefined);
        if (!active) continue;
        if (SessionManager.getSession(active)?.running)
          throw new TurnConflict();
        // On process restart no writer owns the reservation. The original
        // answer and follow-ups were never moved or partially overwritten.
        tx.update(messages)
          .set(
            m.replacement
              ? { replacement: null }
              : { status: 'error', errorMessage: '服务已中断，请重新生成。' },
          )
          .where(eq(messages.id, m.id))
          .run();
      }
      const staged =
        !!previous &&
        (previous.status === 'completed' || previous.backendId !== tail);
      if (staged) {
        tx.update(messages)
          .set({ replacement: { ...next, query: content, selection } })
          .where(target)
          .run();
      } else {
        saveChat(tx, chatRecord);
        const row = {
          ...next,
          chatId,
          messageId,
          query: content,
          status: 'answering' as const,
          responseBlocks: [],
          errorMessage: null,
          replacement: null,
        };
        if (previous) tx.update(messages).set(row).where(target).run();
        else tx.insert(messages).values(row).run();
      }
      return { previous, staged, tail };
    },
    { behavior: 'immediate' },
  );

  function finish(error?: string) {
    const obsolete = db.transaction(
      (tx) => {
        const row = tx
          .select({
            id: messages.id,
            backendId: messages.backendId,
            replacement: messages.replacement,
            status: messages.status,
          })
          .from(messages)
          .where(target)
          .get();
        if (
          !row ||
          (staged
            ? row.replacement?.backendId !== session.id ||
              row.backendId !== previous?.backendId
            : row.backendId !== session.id || row.status !== 'answering')
        ) {
          if (error !== undefined) return;
          throw new Error('Superseded chat session');
        }
        const obsolete: string[] = previous ? [previous.backendId] : [];
        if (staged) {
          if (error !== undefined) {
            tx.update(messages).set({ replacement: null }).where(target).run();
            return;
          }
          const last = tx
            .select({ backendId: messages.backendId })
            .from(messages)
            .where(chat)
            .orderBy(desc(messages.id))
            .get();
          if (last?.backendId !== tail)
            throw new Error('Superseded chat session');
          saveChat(tx, chatRecord);
          const removed = tx
            .delete(messages)
            .where(and(chat, gt(messages.id, row.id)))
            .returning({ backendId: messages.backendId })
            .all();
          for (const item of removed) obsolete.push(item.backendId);
        }
        tx.update(messages)
          .set({
            ...next,
            query: content,
            replacement: null,
            status: error === undefined ? 'completed' : 'error',
            errorMessage: error ?? null,
            responseBlocks: session.getAllBlocks(),
          })
          .where(target)
          .run();
        return obsolete;
      },
      { behavior: 'immediate' },
    );
    // Keep the previous reconnect snapshot until the transaction commits.
    for (const id of obsolete ?? []) SessionManager.discard(id);
  }
  return {
    prior:
      previous?.status === 'error'
        ? SessionManager.getSession(previous.backendId)
        : undefined,
    complete: () => finish(),
    fail: (error: string) => finish(error),
  };
}
export type ChatTurn = ReturnType<typeof beginTurn>;
