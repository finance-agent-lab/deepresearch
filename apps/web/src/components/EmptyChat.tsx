'use client';

import { useRef } from 'react';
import { ChartNoAxesCombined, BookOpen, Telescope, Files } from 'lucide-react';
import Image from 'next/image';
import MessageInput, { type MessageInputHandle } from './MessageInput';
import { useChat } from '@/lib/hooks/useChat';

const prompts = [
  {
    label: '深度研究',
    icon: Telescope,
    tint: 'text-blue-600 dark:text-blue-400',
    text: '请调研人形机器人产业的最新进展，比较主要厂商的技术路线和落地场景，生成一份附来源的研究报告。',
  },
  {
    label: '数据分析',
    icon: ChartNoAxesCombined,
    tint: 'text-emerald-600 dark:text-emerald-400',
    text: '请对比近五年中国新能源汽车的年度销量和增长率，用图表展示趋势，并注明数据来源。',
  },
  {
    label: '对比方案',
    icon: Files,
    tint: 'text-violet-600 dark:text-violet-400',
    text: '从协作、离线使用、数据导出和价格四个方面对比 Notion 与 Obsidian，列出适合各自的使用场景。',
  },
  {
    label: '学习新知',
    icon: BookOpen,
    tint: 'text-amber-600 dark:text-amber-400',
    text: '请用一个生活中的例子，讲清楚大语言模型里的注意力机制，再给我一道自测题。',
  },
];

export default function EmptyChat() {
  const input = useRef<MessageInputHandle>(null);
  const { setOptimizationMode } = useChat();
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <div className="conversation-column my-auto pb-[max(3rem,12dvh)] pt-6">
        <Image
          unoptimized
          src="/swift.webp"
          alt=""
          width={114}
          height={76}
          className="mx-auto mb-4 h-auto w-24 sm:w-[114px]"
        />
        <h1 className="mb-7 text-center text-[26px] font-semibold leading-snug tracking-tight sm:text-[32px]">
          今天想研究什么？
        </h1>
        <MessageInput initial ref={input} />
        <div className="mx-auto mt-5 grid w-fit grid-cols-2 gap-2 sm:flex sm:gap-2.5">
          {prompts.map(({ label, icon: Icon, tint, text }) => (
            <button
              key={label}
              title={text}
              onClick={() => {
                if (label === '深度研究') setOptimizationMode('deepResearch');
                input.current?.insertPrompt(text);
              }}
              className="flex items-center justify-center gap-2 rounded-full border border-light-200 px-3.5 py-2 text-[13px] text-neutral-700 transition-colors hover:border-neutral-300 hover:bg-light-secondary dark:border-dark-200 dark:text-neutral-300 dark:hover:border-neutral-600 dark:hover:bg-dark-secondary"
            >
              <Icon className={tint} size={15} />
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
