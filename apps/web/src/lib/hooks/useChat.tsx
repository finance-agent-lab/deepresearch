'use client';

import { Message } from '@/components/ChatWindow';
import { Block } from '@/lib/types';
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
  researchRequest,
  researchSourceError,
  restoredMode,
  type ResearchMode,
} from './researchMode';
import { isResearchReport, sourcePolicy } from '../prompts/search/report';
import { answerText, completedHistory, readChatStream } from './chatStream';
import { Widget } from '@/components/ChatWindow';
import { restoreChatFile, type UploadedFile } from './uploadBatch';

export type Section = {
  message: Message;
  widgets: Widget[];
  parsedTextBlocks: string[];
  speechMessage: string;
  thinkingEnded: boolean;
  suggestions?: string[];
};

// Completed messages are immutable. Reuse their parsed reports while the next
// answer streams, without retaining older revisions of active messages.
const completedSections = new WeakMap<Message, Section>();

type ChatContext = {
  messages: Message[];
  sections: Section[];
  chatHistory: [string, string][];
  files: File[];
  sources: string[];
  chatId: string | undefined;
  optimizationMode: ResearchMode;
  isMessagesLoaded: boolean;
  loading: boolean;
  notFound: boolean;
  messageAppeared: boolean;
  isReady: boolean;
  hasError: boolean;
  chatModelProvider: ChatModelProvider;
  researchEnded: boolean;
  setResearchEnded: (ended: boolean) => void;
  setOptimizationMode: (mode: ResearchMode) => void;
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
  chatHistory: React.MutableRefObject<[string, string][]>,
  setSources: (sources: string[]) => void,
  setNotFound: (notFound: boolean) => void,
  setFiles: (files: File[]) => void,
  setOptimizationMode: (mode: ResearchMode) => void,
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

  const messages = data.messages as Message[];

  setMessages(messages);

  console.debug(new Date(), 'app:messages_loaded');

  if (messages.length > 0) {
    document.title = messages[0].query;
  }

  setFiles((data.chat.files ?? []).map(restoreChatFile));

  chatHistory.current = completedHistory(messages);
  setSources(data.chat.sources ?? []);
  setOptimizationMode(restoredMode(messages.at(-1)?.optimizationMode));
  setIsMessagesLoaded(true);
  return { last: messages.at(-1), sources: data.chat.sources ?? [] };
};

export const chatContext = createContext<ChatContext>({
  chatHistory: [],
  chatId: '',
  files: [],
  sources: [],
  hasError: false,
  isMessagesLoaded: false,
  isReady: false,
  loading: false,
  messageAppeared: false,
  messages: [],
  sections: [],
  notFound: false,
  optimizationMode: 'speed',
  chatModelProvider: { key: '', providerId: '' },
  researchEnded: false,
  rewrite: () => {},
  sendMessage: () => false,
  setFiles: () => {},
  setSources: () => {},
  setOptimizationMode: () => {},
  setChatModelProvider: () => {},
  setResearchEnded: () => {},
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
  const [messageAppeared, setMessageAppeared] = useState(false);

  const [researchEnded, setResearchEnded] = useState(false);

  const chatHistory = useRef<[string, string][]>([]);
  const [messages, setMessages] = useState<Message[]>([]);

  const [files, setFiles] = useState<File[]>([]);

  const [sources, setSources] = useState<string[]>(['web']);
  const [optimizationMode, setOptimizationMode] =
    useState<ResearchMode>('speed');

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
      let thinkingEnded = false;
      let suggestions: string[] = [];

      const sourceBlocks = msg.responseBlocks.filter(
        (block): block is Block & { type: 'source' } => block.type === 'source',
      );
      const sources = sourceBlocks.flatMap((block) => block.data);

      const widgetBlocks = msg.responseBlocks
        .filter((b) => b.type === 'widget')
        .map((b) => b.data) as Widget[];

      msg.responseBlocks.forEach((block) => {
        if (block.type === 'text') {
          // A reviewed report arrives as a single long message. Parse it once
          // after messageEnd confirms the server saved this version.
          if (msg.reportProgress && msg.status === 'answering') return;
          const { markdown, speech } = prepareAnswerMarkdown(
            block.data,
            sources,
            msg.status === 'answering',
            msg.query,
          );
          let processedText = markdown;
          speechMessage += speech;

          if (processedText.includes('<think>')) {
            const openThinkTag = processedText.match(/<think>/g)?.length || 0;
            const closeThinkTag =
              processedText.match(/<\/think>/g)?.length || 0;

            if (openThinkTag && !closeThinkTag) {
              processedText += '</think> <a> </a>';
            }
          }

          if (block.data.includes('</think>')) {
            thinkingEnded = true;
          }

          textBlocks.push(processedText);
        } else if (block.type === 'suggestion') {
          suggestions = block.data;
        }
      });

      const section = {
        message: msg,
        parsedTextBlocks: textBlocks,
        speechMessage,
        thinkingEnded,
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
    allowedSources: string[] = sources,
  ) => {
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true);
    setResearchEnded(false);
    setMessageAppeared(false);
    const { messageId, backendId, query } = message;
    const update = (changes: Partial<Message>) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.backendId === backendId && m.messageId === messageId
            ? { ...m, ...changes }
            : m,
        ),
      );
    };
    try {
      const response = await request(controller.signal);
      const blocks = await readChatStream(
        response,
        message.responseBlocks,
        (responseBlocks) => {
          if (controller.signal.aborted) return;
          update({ responseBlocks });
          if (
            responseBlocks.some(
              (b) =>
                b.type === 'text' || (b.type === 'source' && b.data.length),
            )
          )
            setMessageAppeared(true);
        },
        () => {
          if (!controller.signal.aborted) setResearchEnded(true);
        },
        (reportProgress) => {
          if (controller.signal.aborted) return;
          update({ reportProgress });
          setMessageAppeared(true);
        },
      );
      if (controller.signal.aborted) return;
      const history: [string, string][] = [
        ...chatHistory.current,
        ['human', query],
        ['assistant', answerText(blocks)],
      ];
      chatHistory.current = history;
      update({
        status: 'completed',
        responseBlocks: blocks,
        reportProgress: undefined,
      });

      // Optional follow-up calls must respect the same source policy.
      if (
        !allowedSources.includes('web') ||
        sourcePolicy(query) !== 'open' ||
        message.optimizationMode === 'deepResearch' ||
        isResearchReport(query) ||
        !blocks.some(
          (b) =>
            b.type === 'source' &&
            b.data.some((s) => /^https?:\/\//i.test(s.metadata.url)),
        )
      )
        return;
      if (getAutoMediaSearch()) {
        setTimeout(() => {
          document.getElementById(`search-images-${messageId}`)?.click();
          document.getElementById(`search-videos-${messageId}`)?.click();
        }, 200);
      }
      if (!blocks.some((b) => b.type === 'suggestion')) {
        void getSuggestions(history)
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
      update({ status: 'error', errorMessage, reportProgress: undefined });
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
        chatHistory,
        setSources,
        setNotFound,
        setFiles,
        setOptimizationMode,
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
                signal,
              }),
            stored.sources,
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
    const mode = rewriting
      ? restoredMode(messages[index].optimizationMode)
      : optimizationMode;
    const sourceError = researchSourceError(
      mode,
      message,
      sources,
      files.length,
    );
    if (sourceError) {
      toast.error(sourceError);
      return false;
    }
    // Check the user's current source restrictions before replacing history.
    if (rewriting) {
      chatHistory.current = completedHistory(messages.slice(0, index));
      setOptimizationMode(mode);
    }
    if (messages.length <= 1) {
      window.history.replaceState(null, '', `/c/${chatId}`);
    }

    messageId = messageId ?? crypto.randomBytes(7).toString('hex');
    const backendId = crypto.randomBytes(20).toString('hex');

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
      ...(rewriting ? prevMessages.slice(0, index) : prevMessages),
      newMessage,
    ]);

    void receive(newMessage, (signal) =>
      fetch('/api/chat', {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: { messageId, chatId, content: message },
          files: files.map((file) => file.fileId),
          sources,
          ...researchRequest(mode),
          history: chatHistory.current,
          chatModel: {
            key: chatModelProvider.key,
            providerId: chatModelProvider.providerId,
          },
          systemInstructions: localStorage.getItem('systemInstructions'),
        }),
      }),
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

  const visibleHistory = useMemo(() => completedHistory(messages), [messages]);
  if (pendingModels)
    return (
      <main className="flex min-h-dvh items-center justify-center bg-light-primary dark:bg-dark-primary px-4">
        <div className="mx-auto w-full max-w-md rounded-xl border border-light-200 dark:border-dark-200 p-6 text-slate-900 dark:text-slate-100">
          <ChooseModels providers={pendingModels} />
        </div>
      </main>
    );
  return (
    <chatContext.Provider
      value={{
        messages,
        sections,
        chatHistory: visibleHistory,
        files,
        sources,
        chatId,
        hasError,
        isMessagesLoaded,
        isReady,
        loading,
        messageAppeared,
        notFound,
        optimizationMode,
        setFiles,
        setSources,
        setOptimizationMode,
        rewrite,
        sendMessage,
        setChatModelProvider,
        chatModelProvider,
        researchEnded,
        setResearchEnded,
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
