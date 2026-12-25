import { deflateRawSync, inflateRawSync } from 'node:zlib';
import type { Chunk } from '@/lib/types';
import type SessionManager from '@/lib/session';
import { traceEvent } from '../../../../../trace.ts';
import { evidencePassages } from '../../../../../utils/pdfEvidence.ts';
import {
  excerptFromPage,
  isWebUrl,
  readEvidence,
  sourceKey,
  type OriginalPage,
  type PageReader,
} from './evidence.ts';
import { unusablePage } from './webQuality.ts';

// Keep extracted text off SessionManager, research steps, snapshots and traces.
// The byte budget is per live report, in addition to per-download parser limits.
const maxStoredBytes = 64 * 1024 * 1024;
type StoredPage = Omit<OriginalPage, 'content'> & { bytes: Buffer };
type Entry = {
  attempts: number;
  pending?: Promise<OriginalPage>;
  page?: StoredPage;
  released?: boolean;
  questions: Set<string>;
  excerpts: Set<string>;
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

// A prior reading step is an attempt, not proof that the URL was readable.
// Allow one retry of an inaccessible original. Never redownload a good one.
export function readingStatus(session: object, source: Chunk) {
  const { url, query } = source.metadata;
  const entry = libraries.get(session)?.entries.get(sourceKey(url));
  if (!entry) return 'new';
  if (entry.page || entry.pending)
    return entry.questions.has(query) ? 'skip' : 'cached';
  return !entry.released && entry.attempts < 2 ? 'retry' : 'skip';
}

export async function readReportEvidence(
  session: SessionManager,
  source: Chunk,
  read: PageReader,
  limit: number,
  question = '',
  failed?: (reason: string) => void,
) {
  const library = libraryFor(session);
  const key = sourceKey(source.metadata.url);
  let entry = library.entries.get(key);
  if (!entry) {
    entry = { attempts: 0, questions: new Set(), excerpts: new Set() };
    library.entries.set(key, entry);
  }
  const cached = !!entry.page;
  const shared = !!entry.pending;
  if (!cached && !shared) {
    if (entry.released || entry.attempts >= 2) return;
    entry.attempts++;
    entry.pending = Promise.resolve().then(() => read(source.metadata.url));
  }
  const pending = entry.pending;
  let original: OriginalPage | undefined;
  let excerptCharacters = 0;
  let reduced = false;
  try {
    const result = await readEvidence(
      source,
      async () => {
        original = entry.page ? unpack(entry.page) : await pending!;
        return original;
      },
      limit,
      question,
      failed,
    );
    excerptCharacters = result?.content.length ?? 0;
    reduced = !!result?.metadata.excerptReduced;
    const issue = result && unusablePage(result);
    // A placeholder is not the original. Leave this URL eligible for the
    // bounded retry. A topical mismatch, however, can change with the query.
    if (issue === 'template') {
      failed?.(issue);
      return;
    }
    if (result && original && libraries.get(session) === library) {
      if (!entry.page && !entry.released) {
        const { title, content, pdf, publishedDate } = original;
        const bytes = deflateRawSync(content, { level: 1 });
        if (library.bytes + bytes.length <= maxStoredBytes) {
          entry.page = {
            title: title.slice(0, 300),
            bytes,
            pdf,
            publishedDate,
          };
          library.bytes += bytes.length;
        } else {
          entry.released = true;
        }
      }
      if (source.metadata.query) entry.questions.add(source.metadata.query);
      if (issue) {
        failed?.(issue);
        return;
      }
      // A search for a different topic can select the very same paragraphs.
      // The user may still explicitly request that document by URL.
      if (source.metadata.query && entry.excerpts.has(result.content)) {
        failed?.('unchanged');
        return;
      }
      entry.excerpts.add(result.content);
    }
    return result;
  } finally {
    if (entry.pending === pending) delete entry.pending;
    traceEvent('search.original', {
      url: source.metadata.url,
      cached,
      shared,
      attempts: entry.attempts,
      retained: !!entry.page,
      storageLimit: entry.released,
      characters: original?.content.length,
      maxChars: limit,
      excerptCharacters,
      reduced,
    });
  }
}

// A writing-time follow-up is strictly local. It cannot trigger a new request,
// use an uploaded file as a website or silently promote a visual transcription.
export function rereadEvidence(
  session: object,
  source: Chunk,
  question: string,
  maxChars = 4000,
): Chunk | undefined {
  const m = source.metadata;
  if (
    !isWebUrl(m.url) ||
    m.fileId ||
    m.unverified ||
    (m.method && m.method !== 'native') ||
    m.evidenceType !== 'excerpt' ||
    !question.trim() ||
    !Number.isSafeInteger(maxChars) ||
    maxChars < 1
  )
    return;
  const page = libraries.get(session)?.entries.get(sourceKey(m.url))?.page;
  if (!page) return;
  const original = unpack(page);
  const limit = Math.min(maxChars, 8500);
  const item = excerptFromPage(source, original, limit, question);
  if (!item) return;
  const content = evidencePassages(item)
    .filter((p) => !p.needsReview)
    .map((p) => p.content)
    .join('\n\n');
  if (!content) return;
  const metadata = { ...item.metadata };
  // A new excerpt may refer to a different physical page of this document.
  delete metadata.page;
  const result = { content, metadata };
  if (unusablePage({ content, metadata: { ...metadata, query: question } }))
    return;
  traceEvent('search.reread', {
    url: m.url,
    characters: original.content.length,
    maxChars: limit,
    excerptCharacters: content.length,
    reduced: !!metadata.excerptReduced,
  });
  return result;
}
