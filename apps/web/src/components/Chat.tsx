'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import MessageInput from './MessageInput';
import MessageBox from './MessageBox';
import { useChat } from '@/lib/hooks/useChat';

export default function Chat() {
  const { sections, messages } = useChat();
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const last = messages.at(-1)!;

  function measure() {
    const el = viewport.current;
    if (!el) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    following.current = remaining < 48;
    setShowJump(!following.current);
  }

  const jump = useCallback(() => {
    const el = viewport.current!;
    el.scrollTop = el.scrollHeight;
    measure();
  }, []);

  const title = messages[0].query;
  useLayoutEffect(() => {
    document.title = title.slice(0, 50) + ' - Vane';
  }, [title]);

  useLayoutEffect(() => {
    // Open saved conversations at the latest question. A new request or a
    // rewrite should re-enable following even if the reader was higher up.
    document
      .getElementById('turn-' + last.messageId)
      ?.scrollIntoView({ block: 'start' });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current!);
    observer.observe(viewport.current!.firstElementChild!);
    return () => observer.disconnect();
  }, [last.backendId, last.messageId]);

  const wasAnswering = useRef(false);
  useLayoutEffect(() => {
    // Reviewed reports arrive all at once. Leave the reader at the heading.
    if (following.current) {
      if (last.status === 'answering') jump();
      else if (wasAnswering.current && last.reportHistory?.length) {
        document
          .getElementById('turn-' + last.messageId)
          ?.scrollIntoView({ block: 'start' });
      }
    }
    wasAnswering.current = last.status === 'answering';
  }, [jump, last]);

  return (
    <>
      <div
        ref={viewport}
        onScroll={measure}
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
      >
        <div className="conversation-column space-y-12 pb-6 pt-4 sm:pt-7">
          {sections.map((section, i) => (
            <MessageBox
              key={section.message.backendId}
              section={section}
              sectionIndex={i}
              isLast={i === sections.length - 1}
            />
          ))}
        </div>
      </div>
      <div className="conversation-column relative shrink-0 pb-[max(14px,env(safe-area-inset-bottom))] pt-2 sm:pb-6">
        {showJump && (
          <button
            type="button"
            className="absolute -top-11 right-4 z-10 flex size-9 sm:right-7 items-center justify-center rounded-full border border-light-200 bg-light-primary shadow-md hover:bg-light-secondary dark:border-dark-300 dark:bg-dark-secondary"
            onClick={jump}
            aria-label="跳到最新消息"
            title="跳到最新消息"
          >
            <ArrowDown size={17} />
          </button>
        )}
        <MessageInput />
      </div>
    </>
  );
}
