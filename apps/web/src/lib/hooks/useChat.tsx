'use client';

import { Message } from '@/components/ChatWindow';
import { Block } from '@/lib/types';
import { chatStreamHeaders } from '../chatProtocol';
import { invalidReport } from '../utils/reportIntegrity';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import crypto from 'crypto';
import { useParams, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { getSuggestions } from '../actions';
import type { MinimalProvider } from '../models/types';
import { selectModel } from '../config/openai';
import ChooseModels from '@/components/Setup/ChooseModels';
import { getAutoMediaSearch } from '../config/clientRegistry';
import { prepareAnswerMarkdown } from '../utils/answerMarkdown';
import {
  defaultResearchMode,
  researchRequest,
  researchSourceError,
} from './researchMode';
import {
  answerDuration,
  answerText,
  completedHistory,
  completedTurnHistory,
  readChatStream,
  requestHistory,
  retryPlan,
} from './chatStream';
import { Widget } from '@/components/ChatWindow';
import { restoreAttachments, type UploadedFile } from './uploadBatch';

export type Section = {
  message: Message;
  widgets: Widget[];
  parsedTextBlocks: string[];
  speechMessage: string;
  allowMedia: boolean;
  suggestions?: string[];
};

// Completed messages are immutable. Reuse their parsed reports while the next
// answer streams, without retaining older revisions of active messages.
const completedSections = new WeakMap<Message, Section>();

type ChatContext = {
  messages: Message[];
  sections: Section[];
  files: File[];
  sources: string[];
  chatId: string | undefined;
  isMessagesLoaded: boolean;
  loading: boolean;
  notFound: boolean;
  isReady: boolean;
  hasError: boolean;
  chatModelProvider: ChatModelProvider;
  researchEnded: boolean;
  setSources: (sources: string[]) => void;
  setFiles: (files: File[]) => void;
  sendMessage: (
    message: string,
    messageId?: string,
    rewrite?: boolean,
  ) => boolean;
  rewrite: (messageId: string) => void;
  setChatModelProvider: (provider: ChatModelProvider) => void;
};

export type File = UploadedFile;

interface ChatModelProvider {
  key: string;
  providerId: string;
}

const checkConfig = async (
  setChatModelProvider: (provider: ChatModelProvider) => void,
  setIsConfigReady: (ready: boolean) => void,
  setHasError: (hasError: boolean) => void,
  chooseModels: (providers: MinimalProvider[]) => void,
  signal: AbortSignal,
) => {
  try {
    const res = await fetch('/api/providers', { signal });
    if (!res.ok) throw new Error();
    const { providers }: { providers: MinimalProvider[] } = await res.json();
    if (signal.aborted) return;
    if (!providers.length) {
      window.location.reload();
      return;
    }
    const chat = selectModel(providers, {
      key: localStorage.getItem('chatModelKey') ?? '',
      providerId: localStorage.getItem('chatModelProviderId') ?? '',
    });
    if (!chat) {
      setIsConfigReady(false);
      chooseModels(providers);
      return;
    }
    localStorage.setItem('chatModelKey', chat.key);
    localStorage.setItem('chatModelProviderId', chat.providerId);
    setChatModelProvider(chat);
    setIsConfigReady(true);
  } catch {
    if (signal.aborted) return;
    toast.error('读取 OpenAI 配置失败，请检查服务和浏览器存储。');
    setIsConfigReady(false);
    setHasError(true);
  }
};

const loadMessages = async (
  chatId: string,
  setMessages: (messages: Message[]) => void,
  setIsMessagesLoaded: (loaded: boolean) => void,
  setSources: (sources: string[]) => void,
  setNotFound: (notFound: boolean) => void,
  setFiles: (files: File[]) => void,
  signal: AbortSignal,
) => {
  const res = await fetch(`/api/chats/${chatId}`, {
    signal,
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  if (res.status === 404) {
    setNotFound(true);
    setIsMessagesLoaded(true);
    return;
  }

  if (!res.ok) throw new Error('无法加载聊天记录。');
  const data = await res.json();
  if (signal.aborted) return;

  const rows = data.messages as (Message & {
    replacement?: Pick<
      Message,
      'query' | 'backendId' | 'createdAt' | 'optimizationMode'
    > & { selection: import('../db/saveChat').ChatSelection };
  })[];
  const committed: Message[] = rows.map((message) => {
    if (
      message.status === 'completed' &&
      invalidReport(message.responseBlocks, message.optimizationMode)
    )
      return {
        ...message,
        status: 'error',
        responseBlocks: [],
        errorMessage: '报告正文、来源或审稿意见与终审版本不符。',
      };
    return { ...message, durationMs: answerDuration(message.responseBlocks) };
  });
  const pending = rows.findIndex((m) => m.replacement);
  const replacement = rows[pending]?.replacement;
  const messages: Message[] = !replacement
    ? committed
    : [
        ...committed.slice(0, pending),
        {
          ...committed[pending],
          query: replacement.query,
          backendId: replacement.backendId,
          createdAt: replacement.createdAt,
          optimizationMode: replacement.optimizationMode,
          status: 'answering',
          responseBlocks: [],
          durationMs: undefined,
          errorMessage: null,
        },
      ];
  setMessages(messages);
  if (messages.length > 0) {
    document.title = messages[0].query;
  }

  const restored = restoreAttachments(data.chat.files ?? []);
  setFiles(restored.files);
  if (restored.rejected) toast.error('部分附件记录无效，请重新上传后再研究。');

  setSources(data.chat.sources ?? []);
  setIsMessagesLoaded(true);
  return {
    last: messages.at(-1),
    prefix: messages.slice(0, -1),
    sources: replacement?.selection.sources ?? data.chat.sources ?? [],
    retry: replacement
      ? {
          rollback: committed,
          preserveOnFailure: true,
          selection: replacement.selection,
        }
      : undefined,
  };
};

export const chatContext = createContext<ChatContext>({
  chatId: '',
  files: [],
  sources: [],
  hasError: false,
  isMessagesLoaded: false,
  isReady: false,
  loading: false,
  messages: [],
  sections: [],
  notFound: false,
  chatModelProvider: { key: '', providerId: '' },
  researchEnded: false,
  rewrite: () => {},
  sendMessage: () => false,
  setFiles: () => {},
  setSources: () => {},
  setChatModelProvider: () => {},
});

function newSession(route?: string) {
  return {
    route,
    id: route || crypto.randomBytes(20).toString('hex'),
    fresh: !route,
  };
}

export const ChatProvider = ({ children }: { children: React.ReactNode }) => {
  const route = useParams<{ chatId: string }>()?.chatId;
  const [session, setSession] = useState(() => newSession(route));
  if (route !== session.route) {
    // Promoting a fresh chat to its own URL must keep its stream alive.
    // A different conversation gets independent history, files and requests.
    setSession(
      route === session.id ? { ...session, route } : newSession(route),
    );
  }
  return (
    <ChatSession
      key={session.id}
      chatId={session.id}
      newChatCreated={session.fresh}
    >
      {children}
    </ChatSession>
  );
};

function ChatSession({
  children,
  chatId,
  newChatCreated,
}: {
  children: React.ReactNode;
  chatId: string;
  newChatCreated: boolean;
}) {
  const initialMessage = useSearchParams()?.get('q') ?? null;

  const [loading, setLoading] = useState(false);

  const [researchEnded, setResearchEnded] = useState(false);

  const [messages, setMessages] = useState<Message[]>([]);

  const [files, setFiles] = useState<File[]>([]);

  const [sources, setSources] = useState<string[]>(['web']);

  const [isMessagesLoaded, setIsMessagesLoaded] = useState(newChatCreated);

  const [notFound, setNotFound] = useState(false);

  const [chatModelProvider, setChatModelProvider] = useState<ChatModelProvider>(
    {
      key: '',
      providerId: '',
    },
  );

  const [pendingModels, setPendingModels] = useState<MinimalProvider[]>();
  const [isConfigReady, setIsConfigReady] = useState(false);
  const [hasError, setHasError] = useState(false);
  const isReady = isConfigReady && isMessagesLoaded;

  const activeRequest = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      activeRequest.current?.abort();
      activeRequest.current = null;
    },
    [chatId],
  );

  const sections = useMemo<Section[]>(() => {
    return messages.map((msg) => {
      const cached = completedSections.get(msg);
      if (cached) return cached;
      const textBlocks: string[] = [];
      let speechMessage = '';

      const sourceBlocks = msg.responseBlocks.filter(
        (block): block is Block & { type: 'source' } => block.type === 'source',
      );
      const sources = sourceBlocks.flatMap((block) => block.data);
      const report =
        msg.optimizationMode === 'deepResearch' ||
        sourceBlocks.some((block) => block.requiresReview) ||
        msg.responseBlocks.some((block) => block.type === 'reportReview');

      const widgetBlocks = msg.responseBlocks
        .filter((b) => b.type === 'widget')
        .map((b) => b.data) as Widget[];

      const suggestions = msg.responseBlocks.findLast(
        (block) => block.type === 'suggestion',
      )?.data;
      // Parse one document so fences, private spans and reference definitions
      // work across saved blocks. A report is visible only after messageEnd.
      const streaming = msg.status === 'answering';
      if (
        msg.status === 'completed' ||
        (streaming && !report && !msg.reportProgress)
      ) {
        const { markdown, speech } = prepareAnswerMarkdown(
          answerText(msg.responseBlocks),
          sources,
          streaming,
          report ? 'report' : 'chat',
        );
        speechMessage = speech;
        if (markdown.trim()) textBlocks.push(markdown);
      }

      const section = {
        message: msg,
        parsedTextBlocks: textBlocks,
        speechMessage,
        allowMedia:
          msg.status === 'completed' &&
          sourceBlocks.some((b) => b.allowMedia === true),
        suggestions,
        widgets: widgetBlocks,
      };
      if (msg.status === 'completed') completedSections.set(msg, section);
      return section;
    });
  }, [messages]);

  const receive = async (
    message: Message,
    request: (signal: AbortSignal) => Promise<Response>,
    prefix: Message[],
    allowedSources: string[] = sources,
    retry?: {
      rollback?: Message[];
      preserveOnFailure: boolean;
      selection?: import('../db/saveChat').ChatSelection;
    },
  ) => {
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setResearchEnded(false);
    const { messageId, backendId, query } = message;
    let persisted = backendId;
    let accepted = false;
    const update = (changes: Partial<Message>) => {
      setMessages((prev) =>
        prev.map((m) =>
          (m.backendId === backendId || m.backendId === persisted) &&
          m.messageId === messageId
            ? { ...m, ...changes }
            : m,
        ),
      );
    };
    try {
      const response = await request(controller.signal);
      accepted = response.ok;
      if (accepted)
        persisted = response.headers.get('x-vane-session-id') ?? backendId;
      const blocks = await readChatStream(
        response,
        message.responseBlocks,
        (responseBlocks) => {
          if (controller.signal.aborted) return;
          update({ responseBlocks });
        },
        () => {
          if (!controller.signal.aborted) setResearchEnded(true);
        },
        (reportProgress, reportHistory) => {
          if (controller.signal.aborted) return;
          update({ reportProgress, reportHistory });
        },
        controller.signal,
        message.optimizationMode,
      );
      if (controller.signal.aborted) return;
      if (retry?.selection) {
        const restored = restoreAttachments(retry.selection.files);
        setFiles(restored.files);
        setSources(retry.selection.sources);
        if (restored.rejected)
          toast.error('部分附件记录无效，请重新上传后再研究。');
      }
      const turn = completedTurnHistory(query, blocks);
      update({
        status: 'completed',
        backendId: persisted,
        responseBlocks: blocks,
        durationMs: answerDuration(blocks),
        reportProgress: undefined,
      });

      // Optional follow-up calls must respect the same source policy.
      if (
        turn.at(-1)?.[0] !== 'assistant' ||
        !allowedSources.includes('web') ||
        !blocks.some((b) => b.type === 'source' && b.allowMedia === true) ||
        blocks.some((b) => b.type === 'reportReview') ||
        !blocks.some(
          (b) =>
            b.type === 'source' &&
            b.data.some((s) => /^https?:\/\//i.test(s.metadata.url)),
        )
      )
        return;
      if (getAutoMediaSearch()) {
        setTimeout(() => {
          for (const kind of ['images', 'videos']) {
            document
              .getElementById(`search-${kind}-${messageId}`)
              ?.dispatchEvent(new Event('vane:prefetch-media'));
          }
        }, 200);
      }
      if (!blocks.some((b) => b.type === 'suggestion')) {
        void getSuggestions([...completedHistory(prefix), ...turn])
          .then((suggestions) => {
            if (!suggestions?.length) return;
            update({
              responseBlocks: [
                ...blocks,
                {
                  id: crypto.randomBytes(7).toString('hex'),
                  type: 'suggestion',
                  data: suggestions,
                },
              ],
            });
          })
          .catch(() => {});
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const errorMessage =
        error instanceof Error &&
        !(error instanceof SyntaxError || error instanceof TypeError)
          ? error.message
          : '回答传输失败，请检查连接或刷新后重试。';
      if (retry?.rollback && (!accepted || retry.preserveOnFailure)) {
        setMessages(retry.rollback);
        toast.error(errorMessage + ' 已保留原对话。');
        return;
      }
      update({
        backendId: persisted,
        status: 'error',
        errorMessage,
        durationMs: Math.max(
          0,
          Date.now() - new Date(message.createdAt).getTime(),
        ),
        reportProgress: undefined,
      });
      toast.error(errorMessage);
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setResearchEnded(true);
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    let controller: AbortController;
    const reload = () => {
      controller?.abort();
      controller = new AbortController();
      void checkConfig(
        setChatModelProvider,
        setIsConfigReady,
        setHasError,
        setPendingModels,
        controller.signal,
      );
    };
    reload();
    window.addEventListener('vane:models', reload);
    return () => {
      controller.abort();
      window.removeEventListener('vane:models', reload);
    };
  }, []);

  useEffect(() => {
    if (
      chatId &&
      !newChatCreated &&
      !isMessagesLoaded &&
      messages.length === 0
    ) {
      const controller = new AbortController();
      loadMessages(
        chatId,
        setMessages,
        setIsMessagesLoaded,
        setSources,
        setNotFound,
        setFiles,
        controller.signal,
      )
        .then((stored) => {
          if (
            controller.signal.aborted ||
            activeRequest.current ||
            stored?.last?.status !== 'answering'
          )
            return;
          const last = stored.last;
          return receive(
            last,
            (signal) =>
              fetch(`/api/reconnect/${last.backendId}`, {
                method: 'POST',
                headers: chatStreamHeaders,
                signal,
              }),
            stored.prefix,
            stored.sources,
            stored.retry,
          );
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setHasError(true);
          toast.error('无法加载聊天记录。');
        });
      return () => controller.abort();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, isMessagesLoaded, newChatCreated, messages.length]);

  const sendMessage: ChatContext['sendMessage'] = (
    message,
    messageId,
    rewriting = false,
  ) => {
    if (
      loading ||
      activeRequest.current ||
      !message.trim() ||
      !chatId ||
      !isConfigReady
    )
      return false;
    const index = rewriting
      ? messages.findIndex((m) => m.messageId === messageId)
      : -1;
    if (rewriting && index === -1) return false;
    const mode = defaultResearchMode;
    const retry = rewriting ? retryPlan(messages, index) : undefined;
    const prefix = retry?.prefix ?? messages;
    const sourceError = researchSourceError(mode, sources, files.length);
    if (sourceError) {
      toast.error(sourceError);
      return false;
    }
    if (messages.length <= 1) {
      window.history.replaceState(null, '', `/c/${chatId}`);
    }

    messageId = messageId ?? crypto.randomBytes(7).toString('hex');
    // An HTTP rejection has no server-side turn. A retry of that local
    // error is a new submission, never permission to replace a stored turn.
    const backendId = 'local-' + crypto.randomBytes(20).toString('hex');
    const replace = retry?.replace;
    const newMessage: Message = {
      messageId,
      chatId,
      backendId,
      query: message,
      optimizationMode: mode,
      responseBlocks: [],
      status: 'answering',
      createdAt: new Date(),
    };

    setMessages((prevMessages) => [
      ...(retry?.prefix ?? prevMessages),
      newMessage,
    ]);

    void receive(
      newMessage,
      (signal) =>
        fetch('/api/chat', {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/json', ...chatStreamHeaders },
          body: JSON.stringify({
            message: { messageId, chatId, content: message, replace },
            files: files.map((file) => file.fileId),
            sources,
            ...researchRequest(mode),
            history: requestHistory(prefix),
            chatModel: {
              key: chatModelProvider.key,
              providerId: chatModelProvider.providerId,
            },
            systemInstructions: localStorage.getItem('systemInstructions'),
          }),
        }),
      prefix,
      sources,
      retry,
    );
    return true;
  };

  const rewrite = (messageId: string) => {
    const original = messages.find((m) => m.messageId === messageId);
    if (original) sendMessage(original.query, messageId, true);
  };

  useEffect(() => {
    if (!isReady || !initialMessage || !isConfigReady || !newChatCreated)
      return;
    // A route change or Strict Mode remount can supersede this initial URL.
    const timer = window.setTimeout(() => sendMessage(initialMessage), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfigReady, isReady, initialMessage, newChatCreated]);

  if (pendingModels)
    return (
      <main className="flex min-h-dvh items-center justify-center bg-light-primary dark:bg-dark-primary px-4">
        <div className="mx-auto my-16 w-full max-w-md rounded-3xl border border-light-200 p-6 shadow-sm dark:border-dark-200 sm:p-8">
          <ChooseModels providers={pendingModels} />
        </div>
      </main>
    );
  return (
    <chatContext.Provider
      value={{
        messages,
        sections,
        files,
        sources,
        chatId,
        hasError,
        isMessagesLoaded,
        isReady,
        loading,
        notFound,
        setFiles,
        setSources,
        rewrite,
        sendMessage,
        setChatModelProvider,
        chatModelProvider,
        researchEnded,
      }}
    >
      {children}
    </chatContext.Provider>
  );
}

export const useChat = () => {
  const ctx = useContext(chatContext);
  return ctx;
};
