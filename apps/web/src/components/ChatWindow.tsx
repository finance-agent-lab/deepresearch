'use client';

import Chat from './Chat';
import EmptyChat from './EmptyChat';
import NextError from 'next/error';
import { useChat } from '@/lib/hooks/useChat';
import { Block } from '@/lib/types';
import type { ResearchMode } from '@/lib/hooks/researchMode';
import type { ReportStep } from '@/lib/hooks/chatStream';
import Loader from './ui/Loader';

export interface BaseMessage {
  chatId: string;
  messageId: string;
  createdAt: Date;
}

export interface Message extends BaseMessage {
  backendId: string;
  query: string;
  responseBlocks: Block[];
  status: 'answering' | 'completed' | 'error';
  reportProgress?: ReportStep;
  reportHistory?: ReportStep[];
  durationMs?: number;
  optimizationMode?: ResearchMode | null;
  errorMessage?: string | null;
}

export interface File {
  fileName: string;
  fileExtension: string;
  fileId: string;
}

export interface Widget {
  widgetType: string;
  params: Record<string, any>;
}

const ChatWindow = () => {
  const { hasError, notFound, messages, isReady } = useChat();

  if (hasError) {
    return (
      <div className="m-auto space-y-4 p-5 text-center text-sm">
        <p role="alert">无法连接服务，请检查网络或模型配置。</p>
        <button
          className="rounded-xl bg-light-secondary px-4 py-2 dark:bg-dark-secondary"
          onClick={() => window.location.reload()}
        >
          重新加载
        </button>
      </div>
    );
  }
  if (!isReady)
    return (
      <div className="m-auto">
        <Loader />
      </div>
    );
  if (notFound) return <NextError statusCode={404} />;
  return messages.length ? <Chat /> : <EmptyChat />;
};

export default ChatWindow;
