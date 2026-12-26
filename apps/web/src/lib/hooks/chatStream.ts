import { chatStreamHeaders } from '../chatProtocol.ts';
import { invalidReport } from '../utils/reportIntegrity.ts';
import { publicAnswerText } from '../utils/answerMarkdown.ts';
import { applyPatch } from 'rfc6902';
import type { Message } from '@/components/ChatWindow';
import type { Block } from '@/lib/types';
import type { ReportProgress } from '../agents/search/types';

export type ReportStep = ReportProgress & { elapsedMs?: number };

export function answerDuration(blocks: Block[]) {
  return blocks.find((block) => block.type === 'text')?.durationMs;
}

export function answerText(blocks: Block[]) {
  return blocks
    .flatMap((b) => (b.type === 'text' ? [b.data] : []))
    .join('\n\n');
}

// A mixed answer can quote an upload anywhere in its text. Decide from that
// turn's sources, even after the user has removed the file from the chat.
export function completedTurnHistory(query: string, blocks: Block[]) {
  const text = answerText(blocks);
  if (!text.trim()) return [];
  const usesUploads = blocks.some(
    (block) =>
      block.type === 'source' &&
      block.data.some(
        ({ metadata }) =>
          metadata?.fileId || !/^https?:\/\//i.test(metadata?.url),
      ),
  );
  const history: [string, string][] = [['user', query]];
  if (!usesUploads) {
    // Exclude private spans and UI-only diagnostics. Legacy text blocks
    // can open a code fence or a thought in one block and close it in another.
    const visible = publicAnswerText(text, true);
    if (visible.trim()) history.push(['assistant', visible]);
  }
  return history;
}

export function completedHistory(messages: Message[]) {
  return messages.flatMap((message) =>
    message.status === 'completed'
      ? completedTurnHistory(message.query, message.responseBlocks)
      : [],
  );
}

const localMessage = (message: Message) =>
  message.backendId.startsWith('local-');

// The server may accept a question and then fail during research. Retain that
// user's wording and source constraints for follow-ups, never partial answers,
// errors or evidence blocks. Media and suggestion requests remain limited to
// completed turns. Build the sequence from the same prefix after a reconnect.
export function requestHistory(messages: Message[]): [string, string][] {
  const history: [string, string][] = [];
  for (const message of messages) {
    if (message.status === 'completed') {
      const turn = completedTurnHistory(message.query, message.responseBlocks);
      if (turn.length) history.push(...turn);
      else history.push(['user', message.query]);
    } else if (
      message.status === 'error' &&
      message.backendId &&
      !localMessage(message)
    )
      history.push(['user', message.query]);
  }
  return history;
}

// A local request rejected before the server assigned it a session has no
// corresponding row to overwrite. Retry it after the saved conversation.
export function retryPlan(messages: Message[], index: number) {
  const target = messages[index];
  const tail = messages.findLast((m) => !localMessage(m));
  const stored = target && !localMessage(target) && tail;
  return {
    prefix: stored
      ? messages.slice(0, index)
      : messages.filter((_, i) => i !== index),
    replace: stored
      ? { target: target.backendId, tail: tail.backendId }
      : undefined,
    rollback: stored ? messages : undefined,
    preserveOnFailure:
      !!stored &&
      (target.status === 'completed' || target.backendId !== tail?.backendId),
  };
}

// /api/chat and /api/reconnect both carry UTF-8, newline-delimited JSON.
async function* chatFrames(response: Response) {
  if (
    !response.ok &&
    response.headers.get('content-type')?.includes('application/json')
  ) {
    const result = await response.json().catch(() => null);
    if (typeof result?.message === 'string' && result.message.trim())
      throw new Error(result.message.slice(0, 500));
  }
  if (!response.ok || !response.body)
    throw new Error(
      response.status === 404
        ? '会话已过期，请刷新查看已保存的回答。'
        : '无法接收回答，请检查服务和模型配置。',
    );
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      // A snapshot can span many reads. Only scan newly decoded text for
      // delimiters instead of splitting the entire unfinished frame each time.
      const lines = decoder.decode(value, { stream: !done }).split('\n');
      lines[0] = pending + lines[0];
      pending = done ? '' : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        yield JSON.parse(line);
      }
      if (done) return;
    }
  } finally {
    // Cleanup of an interrupted HTTP transport must not hold the input open.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// A lost browser connection leaves the server-side research running. Reattach
// once to that exact session. Never resubmit the prompt or retry an agent error.
async function* chatEvents(response: Response, signal?: AbortSignal) {
  const id = response.headers.get('X-Vane-Session-Id');
  const canReconnect = signal && id && /^[a-f0-9-]{36}$/i.test(id);
  try {
    yield* chatFrames(response);
  } catch (error) {
    // A broken transport can reject a read or end midway through a JSON frame.
    if (
      !canReconnect ||
      signal.aborted ||
      !(error instanceof TypeError || error instanceof SyntaxError)
    )
      throw error;
  }
  if (canReconnect && !signal.aborted)
    yield* chatFrames(
      await fetch('/api/reconnect/' + id, {
        method: 'POST',
        headers: chatStreamHeaders,
        signal,
      }),
    );
}

// Keep the snapshot local so messageEnd cannot outrun React state updates.
export async function readChatStream(
  response: Response,
  initial: Block[],
  onBlocks: (blocks: Block[]) => void,
  onResearchComplete: () => void,
  onReportProgress?: (progress: ReportStep, history: ReportStep[]) => void,
  signal?: AbortSignal,
  mode?: Message['optimizationMode'],
) {
  let blocks = initial;
  let appended = false;
  // Progress is local to this connection. Never turn it into answer blocks.
  let reportHistory: ReportStep[] = [];
  let researchEnded = false;
  for await (const event of chatEvents(response, signal)) {
    if (event.type === 'error')
      throw new Error(event.data || '生成失败，请重试。');
    if (event.type === 'messageEnd') {
      // The next offset detects missing or duplicated middle chunks. The
      // terminal lengths catch a lost tail, even for ordinary unreviewed text.
      const expected = event.textLengths;
      if (appended || expected !== undefined) {
        const texts = blocks.filter((b) => b.type === 'text');
        if (
          !Array.isArray(expected) ||
          expected.length !== texts.length ||
          texts.some(
            (b, i) =>
              b.id !== expected[i]?.id || b.data.length !== expected[i]?.length,
          )
        )
          throw new Error('回答正文长度不符，请刷新后重试。');
      }
      if (!answerText(blocks).trim())
        throw new Error('未收到回答正文，请重试。');
      if (invalidReport(blocks, mode))
        throw new Error('报告正文、来源或审稿意见与终审版本不符。');
      return blocks;
    }
    if (event.type === 'researchComplete') {
      if (!researchEnded) onResearchComplete();
      researchEnded = true;
      continue;
    }
    if (event.type === 'progress') {
      const { stage, group, total, block, blocks: partCount } = event.data;
      const previous = reportHistory.at(-1);
      if (
        previous &&
        previous.stage === stage &&
        previous.group === group &&
        previous.block === block &&
        previous.blocks === partCount &&
        previous.total === total
      )
        continue;
      const step = {
        stage,
        ...(group !== undefined && { group }),
        ...(block && partCount && { block, blocks: partCount }),
        total,
        ...(Number.isFinite(event.elapsedMs) && {
          elapsedMs: event.elapsedMs,
        }),
      };
      reportHistory = [...reportHistory, step];
      onReportProgress?.(step, reportHistory);
      continue;
    }
    if (event.type === 'block') {
      const index = blocks.findIndex((b) => b.id === event.block.id);
      blocks = blocks.slice();
      blocks[index === -1 ? blocks.length : index] = event.block;
    } else if (event.type === 'appendText') {
      const index = blocks.findIndex((b) => b.id === event.blockId);
      const previous = blocks[index];
      if (
        previous?.type !== 'text' ||
        typeof previous.data !== 'string' ||
        previous.data.length !== event.offset ||
        typeof event.data !== 'string' ||
        !event.data
      )
        throw new Error('回答片段缺失或顺序不符，请刷新后重试。');
      blocks = blocks.slice();
      blocks[index] = { ...previous, data: previous.data + event.data };
      appended = true;
    } else if (event.type === 'updateBlock') {
      const index = blocks.findIndex((b) => b.id === event.blockId);
      if (index === -1) throw new Error('回答片段缺失，请刷新后重试。');
      const next = structuredClone(blocks[index]);
      if (applyPatch(next, event.patch).some(Boolean))
        throw new Error('回答片段损坏，请刷新后重试。');
      blocks = blocks.slice();
      blocks[index] = next;
    } else continue;
    onBlocks(blocks);
  }
  throw new Error('回答传输中断，请刷新后尝试恢复。');
}
