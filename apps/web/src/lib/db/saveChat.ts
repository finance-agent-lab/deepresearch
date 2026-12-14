import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { uploadPdfNote, type UploadedFile } from '../hooks/uploadBatch.ts';
import { chats, type DBFile } from './schema.ts';

type Chat = Pick<typeof chats.$inferInsert, 'id' | 'title' | 'sources'> & {
  fileIds: string[];
};
type Upload = { name: string } & Pick<UploadedFile, 'pdf' | 'visual'>;

export function saveChat(
  db: Pick<BetterSQLite3Database, 'insert'>,
  { fileIds, ...chat }: Chat,
  getFile: (id: string) => Upload | null,
) {
  const files: DBFile[] = Array.from(new Set(fileIds), (fileId) => {
    const record = getFile(fileId);
    if (!record) return { fileId, name: 'Uploaded File' };
    // Chat history is client-visible. Never copy storage paths, indexes or
    // per-page parser diagnostics from the upload record.
    const { name, pdf, visual } = record;
    return {
      fileId,
      name: name.split(/[\\/]/).pop() || 'Uploaded File',
      pdfNote: uploadPdfNote({ pdf, visual }),
      visual: visual && {
        recognized: visual.recognized,
        skipped: visual.skipped,
      },
    };
  });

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
