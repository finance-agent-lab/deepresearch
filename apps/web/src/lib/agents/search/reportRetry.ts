import { createHash } from 'node:crypto';
import type SessionManager from '../../session';
import type { SearchAgentInput, ResearcherOutput } from './types';
import type { ReportDraftState } from './reportWriter';

type Checkpoint = {
  evidenceTraceId?: string;
  evidenceSessionId: string;
  fingerprint: string;
  research: ResearcherOutput;
  draft: ReportDraftState;
};

// Only a failed, still-live backend session owns its checkpoint. The map
// holds no model, credentials, uploaded material, path or client-provided ID.
const pending = new WeakMap<SessionManager, Checkpoint>();

export function retryIdentity(input: SearchAgentInput, now = new Date()) {
  const { sources, mode, deepResearch, fileIds, systemInstructions, modelKey } =
    input.config;
  if (!modelKey || !deepResearch || fileIds.length || !sources.length) return;
  return createHash('sha256')
    .update(
      JSON.stringify([
        now.toISOString().slice(0, 10),
        input.chatId,
        input.messageId,
        input.followUp,
        input.chatHistory,
        sources,
        mode,
        systemInstructions,
        modelKey,
      ]),
    )
    .digest('hex');
}

export function rememberInterrupted(
  session: SessionManager,
  fingerprint: string | undefined,
  research: ResearcherOutput | null,
  draft: ReportDraftState,
  error: unknown,
  evidenceTraceId?: string,
  evidenceSessionId = session.id,
) {
  if (!fingerprint || !research?.report || !(error instanceof Error)) return;
  if (session.getAllBlocks().some((block) => block.type === 'text')) return;
  // A content rejection needs fresh research. Only a technical failure
  // before publication may reuse the unchanged, private writing inputs.
  if (
    !('status' in error && error.status === 524) &&
    !['APIConnectionError', 'APIConnectionTimeoutError'].some(
      (name) => error.name === name || error.constructor.name === name,
    )
  )
    return;
  pending.set(session, {
    fingerprint,
    evidenceTraceId,
    evidenceSessionId,
    research: structuredClone({ ...research, findings: [] }),
    draft: structuredClone(draft),
  });
  return { evidenceTraceId, evidenceSessionId, groups: draft.groups.length };
}

export function takeInterrupted(
  prior: SessionManager | undefined,
  fingerprint: string | undefined,
) {
  if (!prior) return;
  const saved = pending.get(prior);
  pending.delete(prior);
  if (saved && saved.fingerprint === fingerprint) return saved;
}
