'use client';

/* eslint-disable @next/next/no-img-element */
import React, { MutableRefObject } from 'react';
import { cn } from '@/lib/utils';
import {
  BookCopy,
  Disc3,
  Volume2,
  StopCircle,
  Layers3,
  Plus,
  CornerDownRight,
} from 'lucide-react';
import AnswerMarkdown from './MessageRenderer/AnswerMarkdown';
import ReportPDF from './MessageActions/ReportPDF';
import ReportMarkdown from './MessageActions/ReportMarkdown';
import Copy from './MessageActions/Copy';
import Rewrite from './MessageActions/Rewrite';
import MessageSources from './MessageSources';
import SearchImages from './SearchImages';
import SearchVideos from './SearchVideos';
import { useSpeech } from 'react-text-to-speech';
import { useChat, Section } from '@/lib/hooks/useChat';
import AssistantSteps from './AssistantSteps';
import { ResearchBlock } from '@/lib/types';
import Renderer from './Widgets/Renderer';

const reportSteps = {
  evidence: '正在核对报告证据',
  figures: '正在核对图表数据',
  draft: '正在撰写报告',
  rewrite: '正在修订报告',
  review: '正在复核全文',
  publish: '正在终审并保存报告',
};

const MessageBox = ({
  section,
  sectionIndex,
  dividerRef,
  isLast,
}: {
  section: Section;
  sectionIndex: number;
  dividerRef?: MutableRefObject<HTMLDivElement | null>;
  isLast: boolean;
}) => {
  const {
    loading,
    sendMessage,
    rewrite,
    messages,
    researchEnded,
    chatHistory,
  } = useChat();

  const parsedMessage = section.parsedTextBlocks.join('\n\n');
  const speechMessage = section.speechMessage || '';
  const thinkingEnded = section.thinkingEnded;

  const sourceBlocks = section.message.responseBlocks.filter(
    (block): block is typeof block & { type: 'source' } =>
      block.type === 'source',
  );

  const sources = sourceBlocks.flatMap((block) => block.data);

  const failed = section.message.status === 'error';
  const progress =
    section.message.status === 'answering' && section.message.reportProgress;
  const hasContent = !failed && section.parsedTextBlocks.length > 0;
  const review = section.message.responseBlocks.find(
    (block) => block.type === 'reportReview',
  )?.data;

  const { speechStatus, start, stop } = useSpeech({ text: speechMessage });

  return (
    <div className="space-y-6">
      <div className={'w-full pt-8 break-words'}>
        {section.message.optimizationMode === 'deepResearch' && (
          <p className="mb-2 text-xs font-medium text-sky-700 dark:text-sky-300">
            Deep Research · 深度研究
          </p>
        )}
        <h2 className="text-black dark:text-white font-medium text-3xl lg:w-9/12">
          {section.message.query}
        </h2>
      </div>

      <div className="flex flex-col space-y-9 lg:space-y-0 lg:flex-row lg:justify-between lg:space-x-9">
        <div
          ref={dividerRef}
          className="flex min-w-0 flex-col space-y-6 w-full lg:w-9/12"
        >
          {sources.length > 0 && (
            <div className="flex flex-col space-y-2">
              <div className="flex flex-row items-center space-x-2">
                <BookCopy className="text-black dark:text-white" size={20} />
                <h3 className="text-black dark:text-white font-medium text-xl">
                  Sources
                </h3>
              </div>
              <MessageSources sources={sources} />
            </div>
          )}

          {section.message.responseBlocks
            .filter(
              (block): block is ResearchBlock =>
                block.type === 'research' && block.data.subSteps.length > 0,
            )
            .map((researchBlock) => (
              <div key={researchBlock.id} className="flex flex-col space-y-2">
                <AssistantSteps
                  block={researchBlock}
                  status={section.message.status}
                  isLast={isLast}
                />
              </div>
            ))}

          {isLast &&
            loading &&
            !researchEnded &&
            !section.message.responseBlocks.some(
              (b) => b.type === 'research' && b.data.subSteps.length > 0,
            ) && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-light-secondary dark:bg-dark-secondary border border-light-200 dark:border-dark-200">
                <Disc3 className="w-4 h-4 text-black dark:text-white animate-spin" />
                <span className="text-sm text-black/70 dark:text-white/70">
                  Brainstorming...
                </span>
              </div>
            )}

          {section.widgets.length > 0 && <Renderer widgets={section.widgets} />}

          <div className="flex flex-col space-y-2">
            {progress && (
              <div
                role="status"
                aria-atomic="true"
                className="flex items-start gap-3 rounded-xl border border-light-200 p-4 text-sm dark:border-dark-200"
              >
                <Disc3
                  size={18}
                  className="mt-0.5 shrink-0 text-sky-700 motion-safe:animate-spin dark:text-sky-400"
                />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-black dark:text-white">
                    {reportSteps[progress.stage]} ·{' '}
                    {progress.group
                      ? `第 ${progress.group} 组，共 ${progress.total} 组`
                      : `共 ${progress.total} 组`}
                  </p>
                  <p className="text-black/65 dark:text-white/65">
                    全文通过终审并保存后即可下载。
                  </p>
                </div>
              </div>
            )}
            {!progress && sources.length > 0 && (
              <div className="flex flex-row items-center space-x-2">
                <Disc3
                  className={cn(
                    'text-black dark:text-white',
                    isLast && loading ? 'animate-spin' : 'animate-none',
                  )}
                  size={20}
                />
                <h3 className="text-black dark:text-white font-medium text-xl">
                  Answer
                </h3>
              </div>
            )}

            {failed && (
              <div
                role="alert"
                className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm"
              >
                <p>
                  {section.message.errorMessage || '本次回答未完成，请重试。'}
                </p>
                <button
                  disabled={loading}
                  type="button"
                  className="mt-3 rounded-lg bg-light-secondary px-3 py-2 text-xs dark:bg-dark-secondary disabled:opacity-50"
                  onClick={() => rewrite(section.message.messageId)}
                >
                  重新生成
                </button>
              </div>
            )}
            {hasContent && (
              <>
                <AnswerMarkdown
                  sources={sources}
                  thinkingEnded={thinkingEnded}
                  canExport={section.message.status === 'completed'}
                >
                  {parsedMessage}
                </AnswerMarkdown>

                {section.message.status === 'completed' && review?.trim() && (
                  <details className="min-w-0 max-w-full rounded-xl border border-light-200 text-sm text-black/80 dark:border-dark-200 dark:text-white/80">
                    <summary className="cursor-pointer rounded-xl px-4 py-3 font-medium">
                      审稿意见
                    </summary>
                    <div className="max-h-80 overflow-y-auto whitespace-pre-wrap px-4 pb-4 leading-relaxed [overflow-wrap:anywhere]">
                      {review}
                    </div>
                  </details>
                )}

                {section.message.status !== 'completed' ||
                (loading && isLast) ? null : (
                  <div className="flex flex-wrap items-center justify-between gap-y-2 w-full text-black dark:text-white py-4">
                    <div className="flex flex-row items-center -ml-2">
                      <Rewrite
                        rewrite={rewrite}
                        messageId={section.message.messageId}
                      />
                    </div>
                    <div className="flex min-w-0 max-w-full flex-wrap items-center -mr-2">
                      <ReportPDF section={section} />
                      <ReportMarkdown section={section} />
                      <Copy section={section} />
                      <button
                        onClick={() => {
                          if (speechStatus === 'started') {
                            stop();
                          } else {
                            start();
                          }
                        }}
                        className="p-2 text-black/70 dark:text-white/70 rounded-full hover:bg-light-secondary dark:hover:bg-dark-secondary transition duration-200 hover:text-black dark:hover:text-white"
                      >
                        {speechStatus === 'started' ? (
                          <StopCircle size={16} />
                        ) : (
                          <Volume2 size={16} />
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {isLast &&
                  section.suggestions &&
                  section.suggestions.length > 0 &&
                  hasContent &&
                  !loading && (
                    <div className="mt-6">
                      <div className="flex flex-row items-center space-x-2 mb-4">
                        <Layers3
                          className="text-black dark:text-white"
                          size={20}
                        />
                        <h3 className="text-black dark:text-white font-medium text-xl">
                          Related
                        </h3>
                      </div>
                      <div className="space-y-0">
                        {section.suggestions.map(
                          (suggestion: string, i: number) => (
                            <div key={i}>
                              <div className="h-px bg-light-200/40 dark:bg-dark-200/40" />
                              <button
                                onClick={() => sendMessage(suggestion)}
                                className="group w-full py-4 text-left transition-colors duration-200"
                              >
                                <div className="flex items-center justify-between gap-3">
                                  <div className="flex flex-row space-x-3 items-center">
                                    <CornerDownRight
                                      size={15}
                                      className="group-hover:text-sky-400 transition-colors duration-200 flex-shrink-0"
                                    />
                                    <p className="text-sm text-black/70 dark:text-white/70 group-hover:text-sky-400 transition-colors duration-200 leading-relaxed">
                                      {suggestion}
                                    </p>
                                  </div>
                                  <Plus
                                    size={16}
                                    className="text-black/40 dark:text-white/40 group-hover:text-sky-400 transition-colors duration-200 flex-shrink-0"
                                  />
                                </div>
                              </button>
                            </div>
                          ),
                        )}
                      </div>
                    </div>
                  )}
              </>
            )}
          </div>
        </div>

        {hasContent && (
          <div className="lg:sticky lg:top-20 flex flex-col items-center space-y-3 w-full lg:w-3/12 z-30 h-full pb-4">
            <SearchImages
              query={section.message.query}
              chatHistory={chatHistory}
              messageId={section.message.messageId}
            />
            <SearchVideos
              chatHistory={chatHistory}
              query={section.message.query}
              messageId={section.message.messageId}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default MessageBox;
