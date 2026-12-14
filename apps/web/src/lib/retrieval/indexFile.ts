import Database from 'better-sqlite3';
import { openSync, closeSync, rmSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { terms } from './bm25.ts';

export type Passage = {
  content: string;
  page?: number;
  method?: 'vision';
};

// Immutable, per-upload databases keep independent users and file selections
// separate. Install only a fully built FTS index. Never copy legacy vectors.
export function indexPassages(path: string, chunks: Passage[]) {
  if (!chunks.length) throw new Error('Unreadable upload index');
  const tmp = path + '.' + randomUUID() + '.tmp';
  closeSync(openSync(tmp, 'wx', 0o600));
  try {
    const db = new Database(tmp);
    try {
      db.pragma('journal_mode = MEMORY');
      db.exec(
        'CREATE VIRTUAL TABLE passages USING fts5(words, content UNINDEXED, page UNINDEXED, method UNINDEXED)',
      );
      const insert = db.prepare(
        'INSERT INTO passages(rowid, words,content,page,method) VALUES (?,?,?,?,?)',
      );
      db.transaction(() => {
        chunks.forEach((chunk, i) => {
          if (
            !chunk ||
            typeof chunk.content !== 'string' ||
            !chunk.content.trim()
          )
            throw new Error('Unreadable upload index');
          insert.run(
            i + 1,
            terms(chunk.content).join(' '),
            chunk.content,
            Number.isSafeInteger(chunk.page) && chunk.page! > 0
              ? chunk.page
              : null,
            chunk.method === 'vision' ? 'vision' : null,
          );
        });
        db.exec("INSERT INTO passages(passages) VALUES ('optimize')");
      })();
    } finally {
      db.close();
    }
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function readPassages(path: string): Passage[] {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare('SELECT content, page, method FROM passages ORDER BY rowid')
      .all() as Passage[];
    return rows.map(({ content, page, method }) => ({
      content,
      page: page ?? undefined,
      method: method ?? undefined,
    }));
  } finally {
    db.close();
  }
}
