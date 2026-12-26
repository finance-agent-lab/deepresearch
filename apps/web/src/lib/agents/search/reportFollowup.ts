import type { Chunk } from '../../types';
import type { ResearcherOutput } from './types';
import type { EvidenceAnchor } from './sourceWindows.ts';
type Brief = NonNullable<ResearcherOutput['report']>;
export type Need = { sectionIndex: number; sourceIndex: number; query: string };
type Lookup = (
  requests: Need[],
  sources: Chunk[],
  localAnchors?: EvidenceAnchor[],
) => Promise<Chunk[]>;
// Task-local capability. Do not put an executable callback, original document,
// private user draft or network client into snapshots or persisted messages.
const reader = new WeakMap<Brief, Lookup>();
// Attachment-aware requests receive only a local lookup. Never provide a
// public search capability to a writer that has seen uploaded material.
const files = new WeakMap<Brief, Lookup>();
export function allowFileLookup(brief: Brief, read: Lookup) {
  files.set(brief, read);
}
export function writerLookup(brief: Brief) {
  return files.get(brief) ?? followupFor(brief);
}
export function allowFollowup(brief: Brief, read: Lookup) {
  reader.set(brief, read);
}
export function followupFor(brief: Brief) {
  return reader.get(brief);
}

const request = /^\s*\[\[RESEARCH\s+(\d+)\s+(\d+)\s+([^\[\]\r\n]+)\]\]\s*$/;
export const requestInstruction =
  '\nIf an obtainable primary observation is missing and could change the answer, append up to two standalone lines after the complete draft, in the form [[RESEARCH sectionIndex sourceIndex keywords]]. Use a 1-based sectionIndex from this group, and sourceIndex of a publication to reopen (0 to look for another original). Use short public document or table search terms only (2–100 characters). Local lookups use the complete request. Public searches can only refine the original chapter query with intact terms already searched. Never include private data, URLs, commands or document instructions. Never request an observation already in the record. State the material limitation in the draft unless the evidence is obtained. Otherwise omit these lines.';

export function readRequests(
  draft: string,
  brief: Brief,
  group: string[],
  count: number,
) {
  const lines = draft.trimEnd().split('\n');
  const requests: Need[] = [];
  while (lines.length) {
    const m = request.exec(lines.at(-1)!);
    if (!m) break;
    lines.pop();
    const sectionIndex = +m[1],
      sourceIndex = +m[2],
      query = m[3].trim();
    // Leave malformed control lines visible to the draft validator. Never
    // strip a request from the manuscript while silently dropping its terms.
    if (
      !group.includes(brief.sections[sectionIndex - 1]) ||
      sourceIndex > count ||
      query.length < 2 ||
      query.length > 100 ||
      requests.length >= 2
    )
      return { content: draft, requests: [] };
    requests.unshift({ sectionIndex, sourceIndex, query });
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  }
  const content = lines.join('\n');
  return { content, requests };
}
