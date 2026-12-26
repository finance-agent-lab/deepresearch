import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Chunk } from '@/lib/types';
import type SessionManager from '@/lib/session';
import { traceEvent } from '../../../../../trace.ts';
import {
  readEvidence,
  sourceKey,
  type OriginalPage,
  type PageReader,
} from './evidence.ts';
import { unusablePage } from './webQuality.ts';

// Keep extracted text off SessionManager, research steps, snapshots and traces.
// The byte budget is per live report, in addition to per-download parser limits.
const maxStoredBytes = 64 * 1024 * 1024;
type StoredPage = Omit<OriginalPage, 'content'> & {
  bytes: Buffer;
  characters: number;
};
type Entry = {
  attempts: number;
  pending?: Promise<OriginalPage>;
  page?: StoredPage;
  storageLimited?: boolean;
  questions: Set<string>;
  delivered?: boolean;
};
type Library = {
  entries: Map<string, Entry>;
  bytes: number;
  detach?: () => void;
};
const libraries = new WeakMap<object, Library>();

export function clearOriginals(session: object) {
  const library = libraries.get(session);
  libraries.delete(session);
  library?.entries.clear();
  library?.detach?.();
}

function libraryFor(session: SessionManager) {
  let library = libraries.get(session);
  if (!library) {
    library = { entries: new Map(), bytes: 0 };
    libraries.set(session, library);
    library.detach = session.subscribe?.((event) => {
      if (event === 'end' || event === 'error') clearOriginals(session);
    });
  }
  return library;
}

function unpack({ bytes, ...page }: StoredPage): OriginalPage {
  return { ...page, content: inflateRawSync(bytes).toString() };
}

// A failed download and an unselected result that could not fit in the
// library each get one more attempt. Only accept() records delivery.
function canRetry(entry: Entry) {
  return !entry.delivered && entry.attempts < 2;
}

export function readingStatus(session: object, source: Chunk) {
  const { url, query } = source.metadata;
  const entry = libraries.get(session)?.entries.get(sourceKey(url));
  if (!entry) return 'new';
  if (entry.questions.has(query)) return 'skip';
  if (entry.page || entry.pending) return 'cached';
  return canRetry(entry) ? 'retry' : 'skip';
}

export async function readReportEvidence(
  session: SessionManager,
  source: Chunk,
  read: PageReader,
  failed?: (reason: string) => void,
) {
  const candidate = await readReportCandidate(session, source, read, failed);
  if (!candidate) return;
  if (candidate.delivered()) {
    failed?.('unchanged');
    return;
  }
  candidate.accept();
  return candidate.result;
}

// A successful download is not a delivery. Ranked searches can reject a
// preview or a copy after the whole wave finishes. Keep those originals in
// the library without preventing their later selection in another batch.
export type ReportCandidate = {
  result: Chunk;
  delivered: () => boolean;
  accept: () => void;
};

export async function readReportCandidate(
  session: SessionManager,
  source: Chunk,
  read: PageReader,
  failed?: (reason: string) => void,
): Promise<ReportCandidate | undefined> {
  const library = libraryFor(session);
  const key = sourceKey(source.metadata.url);
  let entry = library.entries.get(key);
  if (!entry) {
    entry = { attempts: 0, questions: new Set() };
    library.entries.set(key, entry);
  }
  const cached = !!entry.page;
  const shared = !!entry.pending;
  if (!cached && !shared) {
    if (!canRetry(entry)) {
      failed?.(entry.delivered ? 'unchanged' : 'unavailable');
      return;
    }
    entry.attempts++;
    // A fresh read can be smaller. Share one compression decision among
    // concurrent callers, without carrying it into the next attempt.
    delete entry.storageLimited;
    entry.pending = Promise.resolve().then(() => read(source.metadata.url));
  }
  const pending = entry.pending;
  let original: OriginalPage | undefined;
  let excerptCharacters = 0;
  try {
    const result = await readEvidence(
      source,
      async () => {
        original = entry.page ? unpack(entry.page) : await pending!;
        return original;
      },
      failed,
    );
    excerptCharacters = result?.content.length ?? 0;
    const issue = result && unusablePage(result);
    // A placeholder is not the original. Leave this URL eligible for the
    // bounded retry. A topical mismatch, however, can change with the query.
    if (issue === 'template') {
      failed?.(issue);
      return;
    }
    if (result && original && libraries.get(session) === library) {
      if (!entry.page && !entry.storageLimited) {
        const { title, content, pdf, pdfSegments, publishedDate } = original;
        const bytes = deflateRawSync(content, { level: 1 });
        const stored = bytes.length + Buffer.byteLength(title, 'utf8') +
          (pdfSegments ? Buffer.byteLength(JSON.stringify(pdfSegments)) : 0);
        if (library.bytes + stored <= maxStoredBytes) {
          entry.page = {
            title,
            bytes,
            characters: content.length,
            method: original.method,
            tableFormat: original.tableFormat,
            webVisualStart: original.webVisualStart,
            pdfSegments,
            pdf,
            publishedDate,
          };
          library.bytes += stored;
        } else {
          entry.storageLimited = true;
        }
      }
      const { query } = source.metadata;
      if (issue && query) {
        entry.questions.add(query);
        failed?.(issue);
        return;
      }
      const record = entry;
      return {
        result,
        // Check at selection time too: a concurrent search sharing this
        // download may have selected it while other reads were pending.
        delivered: () => !!query && !!record.delivered,
        accept() {
          if (query) record.questions.add(query);
          record.delivered = true;
        },
      };
    }
  } finally {
    if (entry.pending === pending) delete entry.pending;
    traceEvent('search.original', {
      url: source.metadata.url,
      cached,
      shared,
      attempts: entry.attempts,
      retained: !!entry.page,
      storageLimit: entry.storageLimited,
      characters: original?.content.length,
      excerptCharacters,
    });
  }
}
