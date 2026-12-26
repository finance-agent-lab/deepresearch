import { retryPlan } from '../src/lib/hooks/chatStream.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { beginTurn, TurnConflict } from '../src/lib/db/chatTurns.ts';
import { messages, chats } from '../src/lib/db/schema.ts';
import SessionManager from '../src/lib/session.ts';

function dbFor(t) {
  const db = drizzle(':memory:');
  t.after(() => db.$client.close());
  db.$client.exec(
    'CREATE TABLE messages(id INTEGER PRIMARY KEY,messageId TEXT NOT NULL,chatId TEXT NOT NULL,backendId TEXT NOT NULL,query TEXT NOT NULL,createdAt TEXT NOT NULL,status TEXT,responseBlocks TEXT,optimizationMode TEXT,errorMessage TEXT); CREATE TABLE chats(id TEXT PRIMARY KEY,title TEXT,createdAt TEXT,sources TEXT,files TEXT);',
  );
  db.$client.exec(
    readFileSync(
      new URL('../drizzle/0004_chat_turns.sql', import.meta.url),
      'utf8',
    ),
  );
  const read = () => db.select().from(messages).orderBy(messages.id).all();
  const selection = () => db.select().from(chats).get();
  function start(messageId, replace, fail = false) {
    const session = SessionManager.createSession();
    t.after(() => SessionManager.discard(session.id));
    if (fail)
      db.$client.exec(
        "CREATE TRIGGER IF NOT EXISTS fail_selection BEFORE INSERT ON chats BEGIN SELECT RAISE(ABORT,'selection write failed'); END;",
      );
    const turn = beginTurn(
      db,
      session,
      { chatId: 'c', messageId, content: messageId, replace },
      'deepResearch',
      {
        sources: ['web'],
        files: [
          {
            fileId: session.id,
            contentId: session.id,
            name: messageId + '.txt',
          },
        ],
      },
    );
    return {
      session,
      turn,
      done() {
        session.emitBlock({
          type: 'text',
          id: session.id,
          data: 'answer ' + messageId,
        });
        turn.complete();
        session.emit('end', {});
        return session.id;
      },
    };
  }
  return { db, read, selection, start };
}
test('duplicate submits, overlapping requests and stale confirmation cannot replace stored history', (t) => {
  const { start, read, selection } = dbFor(t);
  const a = start('A');
  assert.throws(() => start('A'), TurnConflict);
  assert.throws(() => start('other'), TurnConflict);
  const target = a.done();
  const tail = start('B').done();
  const before = read();
  assert.throws(() => start('A'), TurnConflict);
  assert.throws(() => start('A', { target, tail: target }), TurnConflict);
  assert.throws(() => start('B', { target, tail }), TurnConflict);
  assert.throws(() => start('missing', { target, tail }), TurnConflict);
  assert.deepEqual(read(), before);
  assert.equal(selection().files[0].fileId, tail);
  const next = start('A', { target, tail });
  assert.throws(() => start('A', { target, tail }), TurnConflict);
  assert.throws(() => start('C'), TurnConflict);
  assert.equal(read().length, 2);
  assert.deepEqual(read()[0].responseBlocks, before[0].responseBlocks);
  assert.equal(
    read()[0].replacement.selection.files[0].fileId,
    next.session.id,
  );
  const replacement = next.done();
  assert.equal(SessionManager.getSession(target), undefined);
  assert.equal(SessionManager.getSession(tail), undefined);
  assert.equal(read().length, 1);
  assert.equal(read()[0].backendId, replacement);
  assert.equal(selection().files[0].fileId, replacement);
  assert.throws(() => start('A', { target, tail }), TurnConflict);
});
test('a failed rewrite leaves verified answers, later messages and attachment selection intact, including on a failed commit', (t) => {
  const { start, read, selection } = dbFor(t);
  const target = start('A').done();
  const tail = start('B').done();
  const snapshot = read();
  for (const fail of [false, true]) {
    const retry = start('A', { target, tail }, fail);
    if (fail) assert.throws(() => retry.done(), /selection write failed/);
    retry.turn.fail('generation interrupted');
    retry.session.emit('error', { data: 'interrupted' });
    assert.deepEqual(read(), snapshot);
    assert.ok(SessionManager.getSession(target));
    assert.ok(SessionManager.getSession(tail));
    assert.equal(selection().files[0].fileId, tail);
  }
  assert.throws(() => start('C', undefined, true), /selection write failed/);
  assert.deepEqual(read(), snapshot);
  assert.equal(selection().files[0].fileId, tail);
});
test('a lost writer cannot erase a newer reply or resurrect a deleted chat', (t) => {
  const { db, start, read } = dbFor(t);
  const target = start('A').done();
  const earlier = start('A', { target, tail: target });
  SessionManager.discard(earlier.session.id);
  const fresh = start('A', { target, tail: target });
  assert.throws(() => earlier.done(), /Superseded/);
  earlier.turn.fail('timeout');
  assert.equal(read()[0].replacement.backendId, fresh.session.id);
  db.delete(messages).where(eq(messages.chatId, 'c')).run();
  db.delete(chats).run();
  assert.throws(() => fresh.done(), /Superseded/);
  fresh.turn.fail('deleted');
  assert.deepEqual(read(), []);
  assert.deepEqual(db.select().from(chats).all(), []);
});

test('client retries distinguish unaccepted local errors, stored errors and destructive rewrites', () => {
  const a = { backendId: 'local-x', status: 'error' },
    b = { backendId: 'b', status: 'completed' },
    c = { backendId: 'c', status: 'error' };
  const thread = [a, b, c];
  const first = retryPlan(thread, 0);
  assert.equal(first.replace, undefined);
  assert.deepEqual(first.prefix, [b, c]);
  const stored = retryPlan(thread, 2);
  assert.equal(stored.rollback, thread);
  assert.equal(stored.preserveOnFailure, false);
  assert.deepEqual(stored.replace, { target: 'c', tail: 'c' });
  const prior = retryPlan(thread, 1);
  assert.deepEqual(prior.replace, { target: 'b', tail: 'c' });
  assert.equal(prior.preserveOnFailure, true);
  assert.deepEqual(prior.prefix, [a]);
});
