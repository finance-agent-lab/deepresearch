import { timeouts } from './config/timeouts.ts';
import { textDeltaHeader, type TextAppend } from './chatProtocol.ts';
import { verifiedReport } from './utils/reportIntegrity.ts';
import { applyPatch } from 'rfc6902';
import type { Block, ResearchBlockSubStep } from './types';
import type { ReportProgress } from './agents/search/types';

type Listener = (event: string, data: any, append?: TextAppend) => void;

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

  static discard(id: string) {
    const current = sessions.get(id);
    if (!current) return;
    if (current.running) current.emit('error', { data: '会话已结束。' });
    clearTimeout(current.expiry);
    sessions.delete(id);
  }

  chatResponse(signal: AbortSignal, headers?: Headers) {
    const session = this;
    const deltas = headers?.get(textDeltaHeader) === '1';
    const encoder = new TextEncoder();
    let disconnect: (() => void) | undefined;
    let closed = false;
    const detach = () => {
      closed = true;
      disconnect?.();
      signal.removeEventListener('abort', abort);
    };
    let abort: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        abort = () => {
          if (closed) return;
          detach();
          controller.close();
        };
        if (signal.aborted) return abort();
        signal.addEventListener('abort', abort, { once: true });
        disconnect = session.subscribeStream((event, data, append) => {
          if (closed) return;
          // The first event for a block (including a reconnect snapshot) is
          // always complete. Only a live append can use an offset and delta.
          let message = deltas && append ? append : data;
          if (event === 'end') {
            message = { type: 'messageEnd' };
            if (deltas)
              message.textLengths = session.getAllBlocks().flatMap((b) =>
                b.type === 'text' ? [{ id: b.id, length: b.data.length }] : [],
              );
          } else if (event === 'error') {
            message = { type: 'error', data: data.data };
          }
          controller.enqueue(encoder.encode(JSON.stringify(message) + '\n'));
          if (event !== 'data') abort();
        });
        // A completed session can replay its terminal event synchronously.
        if (closed) disconnect();
      },
      cancel: detach,
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'X-Vane-Session-Id': session.id,
        Connection: 'keep-alive',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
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

  get running() {
    return !this.terminal;
  }

  private get elapsedMs() {
    return Math.max(0, Date.now() - this.startedAt);
  }

  emit(event: string, data: any, append?: TextAppend) {
    if (this.terminal) return;
    this.expiry.refresh();
    if (event === 'data' && data.type === 'researchComplete')
      this.researchBoundary = this.blocks.size;
    if (event === 'end' || event === 'error') {
      this.terminal = { event, data };
      this.progress = undefined;
    }
    // A terminal listener may clear all listeners. Finish this broadcast first.
    for (const listener of [...this.listeners]) listener(event, data, append);
    if (this.terminal) {
      this.removeAllListeners();
      clearTimeout(this.expiry);
      this.expiry = this.expireAfter(30 * 60 * 1000);
    }
  }

  // Only the active session needs this snapshot. Never persist progress in
  // responseBlocks or forward draft contents, review notes or internal paths.
  reportProgress({ stage, group, total, block, blocks }: ReportProgress) {
    if (this.terminal) return;
    this.progress = {
      type: 'progress',
      data: {
        stage,
        ...(group !== undefined && { group }),
        ...(block && blocks && { block, blocks }),
        total,
      },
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

  updateBlock(blockId: string, patch: any[], append?: TextAppend) {
    const block = this.blocks.get(blockId);
    if (!block || this.terminal) return;
    // A late error in a batch must leave reconnect clients on the version
    // they received. Single token updates and step appends stay incremental.
    const next = patch.length > 1 ? structuredClone(block) : block;
    if (applyPatch(next, patch).some(Boolean))
      throw new Error('Invalid response block patch');
    this.blocks.set(blockId, next);
    this.emit('data', { type: 'updateBlock', blockId, patch }, append);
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
    let review: { data: string; digest: string } | undefined;
    let published = 0;
    let pending = '';
    let last = 0;
    const flush = () => {
      if (!pending || (!text && !pending.trim())) return;
      const offset = text.length;
      text += pending;
      if (!offset) this.emitBlock({ id, type: 'text', data: text });
      else
        this.updateBlock(
          id,
          [{ op: 'replace', path: '/data', value: text }],
          { type: 'appendText', blockId: id, offset, data: pending },
        );
      last = Date.now();
      pending = '';
    };
    try {
      for await (const { contentChunk, additionalInfo } of stream) {
        if (review) throw new Error('Report verification failed');
        if (
          additionalInfo?.reportBlock !== undefined &&
          additionalInfo.reportBlock !== ++published
        )
          throw new Error('Report verification failed');
        const record = additionalInfo?.reportReview;
        if (record !== undefined) {
          const digest = additionalInfo?.reportDigest;
          if (
            typeof record !== 'string' ||
            !record.trim() ||
            typeof digest !== 'string' ||
            digest.length !== 64
          )
            throw new Error('Report verification failed');
          review = { data: record, digest };
        }
        if (!contentChunk) continue;
        pending += contentChunk;
        // Coalesce rapid token bursts without delaying approved report blocks.
        if (
          additionalInfo?.reportBlock ||
          !text ||
          Date.now() - last >= 120 ||
          pending.length >= 4096
        )
          flush();
      }
    } finally {
      // Include the tail even when the provider fails mid-answer.
      flush();
    }
    if (!text) throw new Error('Empty model response');
    this.updateBlock(id, [
      { op: 'add', path: '/durationMs', value: this.elapsedMs },
    ]);
    // Only publish a completed review. Reconnect and SQLite replay this block.
    if (
      !review &&
      (published ||
        this.getAllBlocks().some(
          (b) => b.type === 'source' && b.requiresReview,
        ))
    )
      throw new Error('Report verification failed');
    if (review) {
      const block = {
        id: crypto.randomUUID(),
        type: 'reportReview' as const,
        ...review,
      };
      if (!verifiedReport([...this.getAllBlocks(), block]))
        throw new Error('Report verification failed');
      this.emitBlock(block);
    }
  }

  // Transport-only keepalives. A long model call may have no tokens to show.
  // Detaching one HTTP request must not stop the writer or another reader.
  subscribeStream(listener: Listener): () => void {
    const timer = setInterval(
      () => listener('data', { type: 'heartbeat' }),
      20_000,
    ).unref();
    const detach = this.subscribe((event, data, append) => {
      if (event !== 'data') clearInterval(timer);
      listener(event, data, append);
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
