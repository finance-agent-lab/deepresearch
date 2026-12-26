import db from '@/lib/db';
import { invalidReport } from '@/lib/utils/reportIntegrity';
import { chats, messages } from '@/lib/db/schema';
import { asc, eq } from 'drizzle-orm';
import SessionManager from '@/lib/session';

export const GET = async (
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  try {
    const { id } = await params;

    const snapshot = db.transaction((tx) => {
      const chat = tx.select().from(chats).where(eq(chats.id, id)).get();
      if (!chat) return;
      const rows = tx
        .select()
        .from(messages)
        .where(eq(messages.chatId, id))
        .orderBy(asc(messages.id))
        .all();
      const saved = rows.map(({ replacement, ...m }) => {
        const saved = { ...m, responseBlocks: m.responseBlocks ?? [] };
        if (
          m.status === 'completed' &&
          invalidReport(m.responseBlocks, m.optimizationMode)
        ) {
          saved.status = 'error';
          saved.responseBlocks = [];
          saved.errorMessage =
            '报告正文、来源或审稿意见与终审记录不符，原记录已保留。';
        }
        if (
          m.status === 'answering' &&
          !SessionManager.getSession(m.backendId)?.running
        ) {
          saved.status = 'error';
          saved.errorMessage = '服务已中断，请重新生成。';
        }
        return replacement &&
          SessionManager.getSession(replacement.backendId)?.running
          ? { ...saved, replacement }
          : saved;
      });
      return { chat, messages: saved };
    });
    return snapshot
      ? Response.json(snapshot)
      : Response.json({ message: 'Chat not found' }, { status: 404 });
  } catch (err) {
    console.error('Error in getting chat by id: ', err);
    return Response.json(
      { message: 'An error has occurred.' },
      { status: 500 },
    );
  }
};

export const DELETE = async (
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  try {
    const { id } = await params;

    const removed = db.transaction(
      (tx) => {
        const removed = tx.delete(chats).where(eq(chats.id, id)).run();
        if (!removed.changes) return;
        return tx
          .delete(messages)
          .where(eq(messages.chatId, id))
          .returning({
            backendId: messages.backendId,
            replacement: messages.replacement,
          })
          .all();
      },
      { behavior: 'immediate' },
    );
    if (!removed)
      return Response.json({ message: 'Chat not found' }, { status: 404 });
    for (const row of removed) {
      SessionManager.discard(row.backendId);
      if (row.replacement) SessionManager.discard(row.replacement.backendId);
    }
    return Response.json(
      { message: 'Chat deleted successfully' },
      { status: 200 },
    );
  } catch (err) {
    console.error('Error in deleting chat by id: ', err);
    return Response.json(
      { message: 'An error has occurred.' },
      { status: 500 },
    );
  }
};
