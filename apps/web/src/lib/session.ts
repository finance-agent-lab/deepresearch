import { timeouts } from './config/timeouts.ts';
import { applyPatch } from 'rfc6902';
import type { Block, ResearchBlockSubStep } from './types';
import type { ReportProgress } from './agents/search/types';

type Listener = (event: string, data: any) => void;

// Route handlers may be bundled separately. Share the per-process registry
// between chat and reconnect in production as well as development.
const registry = globalThis as typeof globalThis & {
  _sessionManagerSessions?: Map<string, SessionManager>;
};
const sessions = (registry._sessionManagerSessions ??= new Map<
  string,
  SessionManager
>());

class SessionManager {
  readonly id: string;
  readonly startedAt = Date.now();
  private blocks = new Map<string, Block>();
  private listeners = new Set<Listener>();
  private progress?: {
    type: 'progress';
    data: ReportProgress;
    elapsedMs: number;
  };
  private researchBoundary?: number;
  private terminal?: { event: string; data: any };
  private expiry: NodeJS.Timeout;

  constructor(id?: string) {
    this.id = id ?? crypto.randomUUID();
    this.expiry = this.expireAfter(Math.max(30 * 60 * 1000, timeouts().report));
  }

  private expireAfter(ms: number) {
    return setTimeout(() => sessions.delete(this.id), ms).unref();
  }

  static getSession(id: string) {
    return sessions.get(id);
  }

  static getAllSessions() {
    return Array.from(sessions.values());
  }

  static createSession() {
    const session = new SessionManager();
    sessions.set(session.id, session);
    return session;
  }

  removeAllListeners() {
    this.listeners.clear();
  }

  private get elapsedMs() {
    return Math.max(0, Date.now() - this.startedAt);
  }

  emit(event: string, data: any) {
    if (this.terminal) return;
    this.expiry.refresh();
    if (event === 'data' && data.type === 'researchComplete')
      this.researchBoundary = this.blocks.size;
    if (event === 'end' || event === 'error') {
      this.terminal = { event, data };
      this.progress = undefined;
    }
    // A terminal listener may clear all listeners. Finish this broadcast first.
    for (const listener of [...this.listeners]) listener(event, data);
    if (this.terminal) {
      this.removeAllListeners();
      clearTimeout(this.expiry);
      this.expiry = this.expireAfter(30 * 60 * 1000);
    }
  }

  // Only the active session needs this snapshot. Never persist progress in
  // responseBlocks or forward draft contents, review notes or internal paths.
  reportProgress({ stage, group, total }: ReportProgress) {
    if (this.terminal) return;
    this.progress = {
      type: 'progress',
      data: { stage, ...(group !== undefined && { group }), total },
      elapsedMs: this.elapsedMs,
    };
    this.emit('data', this.progress);
  }

  emitBlock(block: Block) {
    if (this.terminal) return;
    this.blocks.set(block.id, block);
    this.emit('data', { type: 'block', block });
  }

  getBlock(blockId: string) {
    return this.blocks.get(blockId);
  }

  // Use the same timestamped append for the live stream and saved snapshot.
  // Sending the entire list on each update would repeat every earlier result.
  recordResearchStep(blockId: string, step: ResearchBlockSubStep) {
    if (this.getBlock(blockId)?.type !== 'research') return;
    this.updateBlock(blockId, [
      {
        op: 'add',
        path: '/data/subSteps/-',
        value: { ...step, elapsedMs: this.elapsedMs },
      },
    ]);
  }

  updateBlock(blockId: string, patch: any[]) {
    const block = this.blocks.get(blockId);
    if (!block || this.terminal) return;
    applyPatch(block, patch);
    this.emit('data', { type: 'updateBlock', blockId, patch });
  }

  getAllBlocks() {
    return Array.from(this.blocks.values());
  }

  async streamText(
    stream: AsyncIterable<{
      contentChunk: string;
      additionalInfo?: Record<string, unknown>;
    }>,
  ) {
    const id = crypto.randomUUID();
    let text = '';
    let review: string | undefined;
    let sent = 0;
    let last = 0;
    const flush = () => {
      if (sent === text.length || (!sent && !text.trim())) return;
      if (!sent) this.emitBlock({ id, type: 'text', data: text });
      else
        this.updateBlock(id, [{ op: 'replace', path: '/data', value: text }]);
      last = Date.now();
      sent = text.length;
    };
    try {
      for await (const { contentChunk, additionalInfo } of stream) {
        const record = additionalInfo?.reportReview;
        if (typeof record === 'string' && record.trim()) review = record;
        if (!contentChunk) continue;
        text += contentChunk;
        // Keep the existing replace protocol but coalesce rapid token bursts.
        if (!sent || Date.now() - last >= 120 || text.length - sent >= 4096)
          flush();
      }
    } finally {
      // Include the tail even when the provider fails mid-answer.
      flush();
    }
    if (!sent) throw new Error('Empty model response');
    this.updateBlock(id, [
      { op: 'add', path: '/durationMs', value: this.elapsedMs },
    ]);
    // Only publish a completed review. Reconnect and SQLite replay this block.
    if (review)
      this.emitBlock({
        id: crypto.randomUUID(),
        type: 'reportReview',
        data: review,
      });
  }

  // Transport-only keepalives. A long model call may have no tokens to show.
  // Detaching one HTTP request must not stop the writer or another reader.
  subscribeStream(listener: Listener): () => void {
    const timer = setInterval(
      () => listener('data', { type: 'heartbeat' }),
      20_000,
    ).unref();
    const detach = this.subscribe((event, data) => {
      if (event !== 'data') clearInterval(timer);
      listener(event, data);
    });
    return () => {
      clearInterval(timer);
      detach();
    };
  }

  subscribe(listener: Listener): () => void {
    // Replay one current snapshot per block, never all historical full-text
    // replacements. Preserve the research marker's position before the answer.
    const blocks = this.getAllBlocks();
    for (let i = 0; i <= blocks.length; i++) {
      if (this.researchBoundary === i)
        listener('data', { type: 'researchComplete' });
      if (i < blocks.length)
        listener('data', { type: 'block', block: blocks[i] });
    }
    if (this.progress) listener('data', this.progress);
    if (this.terminal) listener(this.terminal.event, this.terminal.data);
    else this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export default SessionManager;
