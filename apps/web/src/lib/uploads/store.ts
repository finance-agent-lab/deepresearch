import UploadManager from './manager.ts';
import { resolveReadings } from './pdf.ts';
import type { Chunk } from '../types';
import { readUploads } from './archive.ts';
import { IncompletePdfReading } from '../utils/pdfEvidence.ts';

export default class UploadStore {
  private fileIds: string[];
  constructor(fileIds: string[]) {
    this.fileIds = [...new Set(fileIds)];
  }

  async originals(): Promise<Chunk[]> {
    if (!this.fileIds.length || this.fileIds.length > 8)
      throw new Error('Invalid upload selection');
    try {
      const result: Chunk[] = [];
      // A second reading can add visual pages to an existing PDF. Share
      // identical observations on the same physical page only. Keep distinct
      // versions, locations, methods, and repeated lines within one reading.
      const pages = new Map<string, Chunk[]>();
      const dir = UploadManager.uploadsDir;
      const resolve = resolveReadings(dir);
      for (const reading of readUploads(dir, this.fileIds)) {
        const { document, files } = reading;
        const { originals, coverage } = await resolve(reading);
        const [file] = files;
        const id = file.id;
        for (const [i, row] of originals.entries()) {
          const clipped =
            row.page !== undefined && row.page === coverage?.partialPage;
          const address = JSON.stringify([
            document,
            row.page ?? i,
            row.page !== undefined,
            row.method,
          ]);
          const samePage = pages.get(address) ?? [];
          const prior = samePage.find(
            (item) =>
              item.content === row.content &&
              item.metadata.fileId !== id &&
              !item.metadata.aliases?.some(
                (a: { fileId: string }) => a.fileId === id,
              ),
          );
          const aliases = files
            .slice(prior ? 0 : 1)
            .map((f) => ({ fileId: f.id, name: f.name }));
          if (prior) {
            prior.metadata.aliases = [
              ...(prior.metadata.aliases ?? []),
              ...aliases,
            ];
            if (coverage) {
              prior.metadata.pdfPartial = true;
              if (clipped || !prior.metadata.pdfCoverage?.truncated)
                prior.metadata.pdfCoverage = coverage;
              if (clipped) prior.metadata.truncated = true;
            }
            continue;
          }
          const item: Chunk = {
            content: row.content,
            metadata: {
              key: id + ':' + (i + 1),
              fileName: file.name,
              ...(aliases.length ? { aliases } : {}),
              title: file.name,
              fileId: id,
              url: 'file_id://' + id,
              chunkIndex: i,
              page: row.page,
              method: row.method,
              pdfPartial: coverage ? true : undefined,
              pdfCoverage: coverage,
              truncated: clipped || undefined,
              evidenceType: 'excerpt',
              retrievalMethod: 'original',
            },
          };
          result.push(item);
          samePage.push(item);
          pages.set(address, samePage);
        }
      }
      return result;
    } catch (cause) {
      if (cause instanceof IncompletePdfReading) throw cause;
      throw new Error('Unreadable attachment', { cause });
    }
  }
}
