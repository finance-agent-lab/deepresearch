'use client';

import DeleteChat from '@/components/DeleteChat';
import { useChatList } from '@/lib/hooks/chatList';
import { LibraryBig, Paperclip, Globe, SquarePen } from 'lucide-react';
import Link from 'next/link';
import Loader from '@/components/ui/Loader';

export default function Library() {
  const { chats, loading, failed } = useChatList();
  if (loading)
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <Loader />
      </div>
    );
  if (failed)
    return (
      <p role="alert" className="my-16 text-center">
        暂时无法加载对话，请刷新重试。
      </p>
    );
  return (
    <section className="mx-auto max-w-3xl py-10">
      <div className="mb-6 flex items-center gap-2.5">
        <LibraryBig size={22} />
        <h2 className="text-xl font-semibold">全部对话</h2>
        <span className="text-sm text-neutral-500 dark:text-neutral-400">
          {chats.length}
        </span>
      </div>
      {!chats.length && (
        <div className="flex flex-col items-center gap-4 py-16 text-sm">
          <p className="text-neutral-500 dark:text-neutral-400">
            还没有保存的对话
          </p>
          <Link
            href="/"
            className="flex items-center gap-2 rounded-full bg-neutral-900 px-4 py-2 text-white dark:bg-white dark:text-neutral-900"
          >
            <SquarePen size={15} />
            新对话
          </Link>
        </div>
      )}
      <ul className="divide-y divide-light-200 dark:divide-dark-200">
        {chats.map((chat) => (
          <li key={chat.id} className="flex items-center gap-3">
            <Link
              href={`/c/${chat.id}`}
              prefetch={false}
              className="group min-w-0 flex-1 py-4"
            >
              <h3 className="line-clamp-2 font-medium transition-colors [overflow-wrap:anywhere] group-hover:text-blue-500">
                {chat.title}
              </h3>
              <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
                <time dateTime={chat.createdAt}>
                  {new Date(chat.createdAt).toLocaleDateString('zh-CN')}
                </time>
                {!!chat.sources?.length && (
                  <span className="flex items-center gap-1">
                    <Globe size={13} />
                    {chat.sources
                      .map(
                        (source) =>
                          ({
                            web: '网页',
                            discussions: '讨论',
                            academic: '学术',
                          })[source] || source,
                      )
                      .join('、')}
                  </span>
                )}
                {!!chat.files?.length && (
                  <span className="flex items-center gap-1">
                    <Paperclip size={13} />
                    {chat.files.length} 个附件
                  </span>
                )}
              </div>
            </Link>
            <DeleteChat chatId={chat.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}
