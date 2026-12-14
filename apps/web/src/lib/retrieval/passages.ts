import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import UploadManager from '../uploads/manager.ts';
import { pdfPartial } from '../utils/pdfEvidence.ts';
import type { Chunk } from '../types';
import { bm25Scores, queryTerms } from './bm25.ts';
import { indexPassages, type Passage } from './indexFile.ts';

type Row = Passage & { id: number };
type FileRecord = NonNullable<ReturnType<typeof UploadManager.getFile>>;

function openFile(fileId: string) {
  const file = UploadManager.getFile(fileId);
  if (!file) throw new Error('Unreadable upload index');
  let path = file.contentPath;
  if (path.endsWith('.json')) {
    const cache = path + '.fts5.sqlite';
    if (!existsSync(cache))
      indexPassages(cache, UploadManager.getFileChunks(fileId, file));
    path = cache;
  }
  return {
    file,
    db: new Database(path, { readonly: true, fileMustExist: true }),
  };
}

function passage(row: Row, file: FileRecord): Chunk {
  return {
    content: row.content,
    metadata: {
      key: file.id + ':' + row.id,
      fileName: file.name,
      title: file.name,
      fileId: file.id,
      url: 'file_id://' + file.id,
      chunkIndex: row.id - 1,
      page: row.page ?? undefined,
      method: row.method ?? undefined,
      pdfPartial: pdfPartial(file.pdf),
      evidenceType: 'excerpt',
      retrievalMethod: 'bm25',
    },
  };
}

export function openPassages(fileIds: string[]) {
  const files: ReturnType<typeof openFile>[] = [];
  const close = () => {
    for (const { db } of files) if (db.open) db.close();
  };
  const ids = [...new Set(fileIds)];
  if (!ids.length || ids.length > 8)
    throw new Error('Invalid upload selection');
  try {
    for (const id of ids) files.push(openFile(id));
  } catch {
    close();
    throw new Error('Unreadable upload index');
  }
  function search(
    queries: string[],
    limit: number,
    exclude: Set<string>,
  ): Chunk[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || !queries.length) return [];
    const wanted = queries.slice(0, 8);
    const take = Math.min(limit, 64);
    const candidates = new Map<string, Chunk>();
    const seeds = new Set<string>();
    for (const { db, file } of files) {
      const add = (row: Row) => {
        const key = file.id + ':' + row.id;
        if (!exclude.has(key) && !candidates.has(key))
          candidates.set(key, passage(row, file));
      };
      const lookup = db.prepare(
        'SELECT rowid AS id,content,page,method FROM passages WHERE passages MATCH ? ORDER BY rank LIMIT ?',
      );
      for (const query of wanted) {
        const tokens = queryTerms(query);
        if (!tokens.length) continue;
        const match = tokens.map((t) => '"' + t + '"').join(' OR ');
        for (const row of lookup.all(match, take + exclude.size) as Row[])
          add(row);
      }
      // A bounded directory view covers the first page and short documents,
      // including an English diagram with a Chinese question. These are
      // candidates only. The decision step must accept an actual passage.
      if (!exclude.size) {
        const rows = db
          .prepare(
            'SELECT rowid AS id,content,page,method FROM passages ORDER BY rowid LIMIT 9',
          )
          .all() as Row[];
        if (!rows.length) throw new Error('Unreadable upload index');
        for (const row of rows.length <= 8 ? rows : rows.slice(0, 1)) {
          add(row);
          seeds.add(file.id + ':' + row.id);
        }
      }
    }
    const all = [...candidates.values()];
    const texts = all.map((c) => c.content);
    const scores = wanted.map((q) => bm25Scores(q, texts));
    const ranked = all
      .map((chunk, i) => {
        const values = scores.map((row) => row[i]);
        return {
          chunk,
          score: Math.max(...values) + 0.15 * values.reduce((a, b) => a + b, 0),
          seed: seeds.has(chunk.metadata.key),
        };
      })
      .sort((a, b) => b.score - a.score || Number(b.seed) - Number(a.seed));
    const selected: Chunk[] = [],
      others: Chunk[] = [];
    const represented = new Set<string>();
    for (const { chunk } of ranked) {
      const { fileId } = chunk.metadata;
      (represented.has(fileId) ? others : selected).push(chunk);
      represented.add(fileId);
    }
    return [...selected, ...others].slice(0, take);
  }
  return { search, close };
}
