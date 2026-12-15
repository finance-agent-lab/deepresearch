'use client';

import {
  ArrowUpRight,
  CircleAlert,
  RotateCcw,
  Square,
  Volume2,
} from 'lucide-react';
import { useSpeech } from 'react-text-to-speech';
import { memo, useMemo } from 'react';
import { useChat, type Section } from '@/lib/hooks/useChat';
import { sourcePolicy } from '@/lib/prompts/search/report';
import AnswerMarkdown from './MessageRenderer/AnswerMarkdown';
import ReportPDF from './MessageActions/ReportPDF';
import ReportMarkdown from './MessageActions/ReportMarkdown';
import Copy from './MessageActions/Copy';
import MessageSources from './MessageSources';
import SearchImages from './SearchImages';
import SearchVideos from './SearchVideos';
import AssistantSteps from './AssistantSteps';
import Renderer from './Widgets/Renderer';

const Answer = memo(AnswerMarkdown);

export default function MessageBox({
  section,
  sectionIndex,
  isLast,
}: {
  section: Section;
  sectionIndex: number;
  isLast: boolean;
}) {
  const {
    loading,
    sendMessage,
    rewrite,
    researchEnded,
    sources: enabled,
  } = useChat();
  const { message, parsedTextBlocks, thinkingEnded, widgets, suggestions } =
    section;
  const { query, messageId, responseBlocks, status } = message;
  const sources = useMemo(
    () =>
      responseBlocks.flatMap((block) =>
        block.type === 'source' ? block.data : [],
      ),
    [responseBlocks],
  );
  const review = responseBlocks.find(
    (block) => block.type === 'reportReview',
  )?.data;
  const failed = status === 'error';
  const completed = status === 'completed';
  const { speechStatus, start, stop } = useSpeech({
    text: section.speechMessage,
  });
  const speaking = speechStatus === 'started';
  const media =
    completed && enabled.includes('web') && sourcePolicy(query) === 'open';
  const mediaProps = media && {
    query,
    messageId,
    sectionIndex,
  };
  const retry = () => {
    if (
      isLast ||
      window.confirm('重新生成会移除这条消息之后的对话，是否继续？')
    )
      rewrite(messageId);
  };

  return (
    <article id={'turn-' + messageId} className="min-w-0 scroll-mt-5">
      <div className="mb-6 ml-auto w-fit max-w-[90%] rounded-[20px] bg-[#f1f1f3] px-4 py-3 dark:bg-dark-secondary sm:max-w-[82%]">
        {message.optimizationMode === 'deepResearch' && (
          <span className="mb-1 block text-xs font-medium text-blue-700 dark:text-blue-300">
            深度研究
          </span>
        )}
        <h2 className="whitespace-pre-wrap text-[15px] leading-6 [overflow-wrap:anywhere]">
          {query}
        </h2>
      </div>
      <div className="min-w-0 space-y-4 sm:px-1">
        <AssistantSteps
          message={message}
          researchEnded={isLast && researchEnded}
        />
        {widgets.length > 0 && <Renderer widgets={widgets} />}
        {failed ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-2xl bg-rose-500/5 p-4 text-sm"
          >
            <CircleAlert size={16} className="mt-0.5 shrink-0 text-rose-500" />
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p>{message.errorMessage || '本次回答未完成，请重试。'}</p>
              <button
                disabled={loading}
                type="button"
                className="mt-3 flex items-center gap-2 font-medium hover:underline disabled:opacity-50"
                onClick={retry}
              >
                <RotateCcw size={14} />
                重新生成
              </button>
            </div>
          </div>
        ) : (
          parsedTextBlocks.length > 0 && (
            <Answer
              sources={sources}
              thinkingEnded={thinkingEnded}
              canExport={completed}
            >
              {parsedTextBlocks.join('\n\n')}
            </Answer>
          )
        )}
        {completed && review?.trim() && (
          <details className="min-w-0 max-w-full rounded-xl border border-light-200 text-sm text-black/80 dark:border-dark-200 dark:text-white/80">
            <summary className="cursor-pointer rounded-xl px-4 py-3 font-medium">
              审稿意见
            </summary>
            <div className="max-h-80 overflow-y-auto whitespace-pre-wrap px-4 pb-4 leading-relaxed [overflow-wrap:anywhere]">
              {review}
            </div>
          </details>
        )}
        {(completed || sources.length > 0) && (
          <div className="-mx-2 flex flex-wrap items-center gap-y-1">
            {completed && (
              <>
                <Copy section={section} />
                <button
                  title={speaking ? '停止朗读' : '朗读回答'}
                  aria-label={speaking ? '停止朗读' : '朗读回答'}
                  className="icon-button size-8"
                  onClick={() => (speaking ? stop() : start())}
                >
                  {speaking ? <Square size={15} /> : <Volume2 size={16} />}
                </button>
                <button
                  className="icon-button size-8 disabled:opacity-50"
                  disabled={loading}
                  title="重新生成"
                  aria-label="重新生成"
                  onClick={retry}
                >
                  <RotateCcw size={15} />
                </button>
              </>
            )}
            <div className="flex flex-wrap items-center gap-1">
              <MessageSources sources={sources} />
              {mediaProps && (
                <>
                  <SearchImages {...mediaProps} />
                  <SearchVideos {...mediaProps} />
                </>
              )}
            </div>
            {completed && (
              <div className="ml-auto flex flex-wrap items-center">
                <ReportPDF section={section} />
                <ReportMarkdown section={section} />
              </div>
            )}
          </div>
        )}
        {isLast && !loading && completed && !!suggestions?.length && (
          <div className="pt-4">
            <h3 className="mb-2 text-[13px] font-medium text-neutral-500 dark:text-neutral-400">
              相关问题
            </h3>
            {suggestions.map((suggestion, i) => (
              <button
                key={i}
                onClick={() => sendMessage(suggestion)}
                className="flex w-full items-center justify-between gap-4 border-t border-light-200 py-3 text-left text-sm transition-colors hover:text-blue-600 dark:border-dark-200 dark:hover:text-blue-400"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {suggestion}
                </span>
                <ArrowUpRight className="shrink-0" size={15} />
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
