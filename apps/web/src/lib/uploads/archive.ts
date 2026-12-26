import Database from 'better-sqlite3';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { UploadedFile } from '../hooks/uploadBatch';

export type Passage = { content: string; page?: number; method?: 'vision' };
export type UploadRecord = Pick<UploadedFile, 'pdf' | 'visual'> & {
  id: string;
  name: string;
  uploadedAt: string;
};
type FileInfo = UploadRecord & { contentId: string };
type Stored = {
  info: string;
  contentId: string;
  binding: string;
  digest: string;
  original: string;
};

const format = 0x56414e45;
const hash = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('hex');
const fingerprint = (original: string, pages: string | null) =>
  hash(original + '\n' + (pages ?? 'native'));
const layout = `
CREATE TABLE originals (
  original TEXT PRIMARY KEY, bytes BLOB NOT NULL CHECK(length(bytes)>0)
) STRICT;
CREATE TABLE readings(
  contentId TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
  original TEXT NOT NULL REFERENCES originals(original), pages TEXT
) STRICT;
CREATE TABLE uploads(
  id TEXT PRIMARY KEY, info TEXT NOT NULL, binding TEXT NOT NULL,
  contentId TEXT NOT NULL REFERENCES readings(contentId)
) STRICT;
`;

function withArchive<T>(
  dir: string,
  write: boolean,
  run: (db: Database.Database) => T,
) {
  const path = join(dir, 'attachments.sqlite');
  if (write) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    closeSync(openSync(path, 'a', 0o600));
  }
  const db = new Database(path, {
    fileMustExist: true,
    readonly: !write,
    timeout: 10000,
  });
  try {
    db.pragma('foreign_keys=ON');
    if (write) db.pragma('synchronous=FULL');
    const tx = db.transaction(() => {
      const identity = db.pragma('application_id', { simple: true });
      if (
        write &&
        identity === 0 &&
        !db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()
      ) {
        db.exec(layout);
        db.pragma('application_id=' + format);
      } else if (identity !== format)
        throw new Error('Invalid attachment archive');
      return run(db);
    });
    return write ? tx.immediate() : tx.deferred();
  } finally {
    db.close();
  }
}

function checked(rows: Passage[]) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some(
      (row) =>
        typeof row?.content !== 'string' ||
        !row.content.trim() ||
        (row.page !== undefined &&
          (!Number.isSafeInteger(row.page) || row.page < 1)) ||
        (row.method !== undefined && row.method !== 'vision'),
    )
  )
    throw new Error('Unreadable attachment');
  return rows.map(({ content, page, method }) => ({ content, page, method }));
}

function lookup(db: Database.Database, id: string) {
  const row = db
    .prepare(
      'SELECT u.info,u.binding,u.contentId,r.digest,r.original FROM uploads u JOIN readings r USING(contentId) WHERE u.id=?',
    )
    .get(id) as Stored | undefined;
  if (!row) return null;
  const info = JSON.parse(row.info) as UploadRecord;
  if (
    info.id !== id ||
    !info.name ||
    row.binding !== hash(row.info + row.contentId + row.digest)
  )
    throw new Error('Invalid attachment record');
  const file: FileInfo = { ...info, contentId: row.contentId };
  return { file, digest: row.digest, original: row.original };
}

// Raw bytes and each distinct reading are immutable. An opaque upload ID
// grants access to just one reading. Content IDs cannot open an attachment.
export function saveUpload(
  dir: string,
  record: UploadRecord,
  bytes: Buffer,
  rows: Passage[],
) {
  const originals = checked(rows);
  if (
    !record.id?.trim() ||
    !record.name?.trim() ||
    !record.uploadedAt?.trim() ||
    !bytes.length
  )
    throw new Error('Invalid attachment');
  const native =
    originals.length === 1 &&
    !originals[0].method &&
    !originals[0].page &&
    Buffer.from(originals[0].content).equals(bytes);
  const pages = native ? null : JSON.stringify(originals);
  const original = hash(bytes);
  const digest = fingerprint(original, pages);
  const info = JSON.stringify(record);
  return withArchive(dir, true, (db) => {
    const added = db
      .prepare(
        'INSERT INTO originals VALUES(?,?) ON CONFLICT(original) DO NOTHING',
      )
      .run(original, bytes);
    if (!added.changes) {
      const existing = db
        .prepare('SELECT bytes FROM originals WHERE original=?')
        .get(original) as { bytes: Buffer };
      // A verified re-upload can restore an unreadable payload while keeping
      // every existing grant. Never overwrite a different, intact payload.
      if (!existing.bytes.equals(bytes)) {
        if (hash(existing.bytes) === original)
          throw new Error('Conflicting attachment bytes');
        db.prepare('UPDATE originals SET bytes=? WHERE original=?').run(
          bytes,
          original,
        );
      }
    }
    db.prepare(
      'INSERT INTO readings VALUES(?,?,?,?) ON CONFLICT(digest) DO NOTHING',
    ).run(randomUUID(), digest, original, pages);
    const stored = db
      .prepare('SELECT contentId,original,pages FROM readings WHERE digest=?')
      .get(digest) as {
      contentId: string;
      original: string;
      pages: string | null;
    };
    if (stored.original !== original || stored.pages !== pages) {
      if (fingerprint(stored.original, stored.pages) === digest)
        throw new Error('Conflicting attachment reading');
      db.prepare('UPDATE readings SET original=?,pages=? WHERE digest=?').run(
        original,
        pages,
        digest,
      );
    }
    const { contentId } = stored;
    db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run(
      record.id,
      info,
      hash(info + contentId + digest),
      contentId,
    );
    return contentId;
  });
}

export type Reading = {
  files: FileInfo[];
  // Selection-local ordinal. No content hash is exposed to clients or models.
  document: number;
  originals: Passage[];
};

// Check metadata for every grant and the complete payload of each distinct
// document and reading. Fail the entire selection before saving a chat or
// exposing any passages. Metadata preflight need not materialize the text.
function selection(dir: string, ids: string[], decode: boolean) {
  if (!ids.length) return [];
  return withArchive(dir, false, (db) => {
    const selected = new Map<string, Reading>();
    const documents = new Map<string, number>();
    const payload = db.prepare('SELECT bytes FROM originals WHERE original=?');
    const reading = db.prepare('SELECT pages FROM readings WHERE contentId=?');
    for (const id of new Set(ids)) {
      const row = lookup(db, id);
      if (!row) throw new Error('Missing attachment');
      const { file, original } = row;
      const prior = selected.get(file.contentId);
      if (prior) {
        prior.files.push(file);
        continue;
      }
      const body = reading.get(file.contentId) as
        { pages: string | null } | undefined;
      if (!body || fingerprint(original, body.pages) !== row.digest)
        throw new Error('Damaged attachment');
      const { pages } = body;
      let originals: Passage[] = [];
      if (!documents.has(original) || (decode && pages === null)) {
        const data = payload.get(original) as { bytes: Buffer } | undefined;
        if (!data || hash(data.bytes) !== original)
          throw new Error('Damaged attachment');
        if (!documents.has(original)) documents.set(original, documents.size);
        if (decode && pages === null)
          originals = checked([{ content: data.bytes.toString('utf8') }]);
      }
      if (decode && pages !== null) originals = checked(JSON.parse(pages));
      selected.set(file.contentId, {
        files: [file],
        document: documents.get(original)!,
        originals,
      });
    }
    return [...selected.values()];
  });
}

export function readUploads(dir: string, ids: string[]) {
  return selection(dir, ids, true);
}

// Re-open only the PDF bound to this grant. Do not keep the binary of every
// selected attachment in memory while a long document is being decoded.
export function readUploadPdf(dir: string, id: string, contentId: string) {
  return withArchive(dir, false, (db) => {
    const row = lookup(db, id);
    if (!row?.file.pdf || row.file.contentId !== contentId)
      throw new Error('Invalid PDF grant');
    const data = db
      .prepare(
        'SELECT pages,bytes FROM readings JOIN originals USING(original) WHERE contentId=?',
      )
      .get(contentId) as { pages: string | null; bytes: Buffer } | undefined;
    if (
      !data ||
      fingerprint(row.original, data.pages) !== row.digest ||
      hash(data.bytes) !== row.original
    )
      throw new Error('Damaged PDF attachment');
    return data.bytes;
  });
}

export function uploadedFiles(dir: string, ids: string[]) {
  const files = new Map<string, FileInfo>();
  try {
    for (const group of selection(dir, ids, false))
      for (const file of group.files) files.set(file.id, file);
    return files;
  } catch {
    return new Map<string, FileInfo>();
  }
}
