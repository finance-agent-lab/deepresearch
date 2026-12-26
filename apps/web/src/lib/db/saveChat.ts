import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { uploadPdfNote, type UploadedFile } from '../hooks/uploadBatch.ts';
import { chats, type DBFile } from './schema.ts';

export type ChatSelection = {
  files: DBFile[];
  sources: NonNullable<typeof chats.$inferInsert.sources>;
};
type Upload = { name: string; contentId: string } & Pick<
  UploadedFile,
  'pdf' | 'visual'
>;

export function chatFiles(
  fileIds: string[],
  getFile: (id: string) => Upload | null,
) {
  const files: DBFile[] = [];
  const seen = new Set<string>();
  for (const fileId of new Set(fileIds)) {
    const record = getFile(fileId);
    if (!record?.contentId) throw new Error('Unreadable attachment');
    if (seen.has(record.contentId)) continue;
    seen.add(record.contentId);
    // Chat history is client-visible. Never copy storage paths, indexes or
    // per-page parser diagnostics from the upload record.
    const { name, pdf, visual } = record;
    files.push({
      fileId,
      contentId: record.contentId,
      name: name.split(/[\\/]/).pop() || 'Uploaded File',
      pdfNote: uploadPdfNote({ pdf, visual }),
      visual: visual && {
        recognized: visual.recognized,
        skipped: visual.skipped,
      },
    });
  }

  return files;
}

export function saveChat(
  db: Pick<BetterSQLite3Database, 'insert'>,
  {
    files,
    ...chat
  }: ChatSelection & Pick<typeof chats.$inferInsert, 'id' | 'title'>,
) {
  // This is the current selection, including explicit removals. Preserve the
  // original title and creation time when the next turn changes attachments.
  db.insert(chats)
    .values({ ...chat, createdAt: new Date().toISOString(), files })
    .onConflictDoUpdate({
      target: chats.id,
      set: { files, sources: chat.sources },
    })
    .run();
}
