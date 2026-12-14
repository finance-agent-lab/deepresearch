import { Clock, Edit, Share, FileText } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState, Fragment } from 'react';
import { formatTimeDifference } from '@/lib/utils';
import DeleteChat from './DeleteChat';
import {
  Popover,
  PopoverButton,
  PopoverPanel,
  Transition,
} from '@headlessui/react';
import ReportPDF from './MessageActions/ReportPDF';
import ReportMarkdown, {
  isReportSection,
} from './MessageActions/ReportMarkdown';
import { downloadFile } from './MessageActions/downloadFile';
import { reportMarkdown } from '@/lib/utils/reportMarkdown';
import { answerText } from '@/lib/hooks/chatStream';
import { useChat, Section } from '@/lib/hooks/useChat';

const exportAsMarkdown = (sections: Section[], title: string) => {
  const date = new Date(
    sections[0].message.createdAt || Date.now(),
  ).toLocaleString();
  let md = `# 💬 Chat Export: ${title}\n\n`;
  md += `*Exported on: ${date}*\n\n---\n`;

  sections.forEach((section) => {
    md += `\n---\n`;
    md += `**🧑 User**  
`;
    md += `*${new Date(section.message.createdAt).toLocaleString()}*\n\n`;
    md += `> ${section.message.query.replace(/\n/g, '\n> ')}\n`;

    if (section.message.responseBlocks.length > 0) {
      md += `\n---\n`;
      md += `**🤖 Assistant**  
`;
      md += `*${new Date(section.message.createdAt).toLocaleString()}*\n\n`;
      const blocks = section.message.responseBlocks;
      const sources = blocks.flatMap((b) =>
        b.type === 'source' ? b.data : [],
      );
      md += reportMarkdown(answerText(blocks), sources) + '\n';
    }
  });
  md += '\n---\n';
  downloadFile(
    `${title || 'chat'}.md`,
    new Blob([md], { type: 'text/markdown;charset=utf-8' }),
  );
};

const Navbar = () => {
  const { sections, chatId } = useChat();
  const [now, setNow] = useState(() => new Date());
  const first = sections[0]?.message;
  const query = first?.query || 'New Conversation';
  const title = query.length > 30 ? `${query.slice(0, 30).trim()}...` : query;
  const timeAgo = first ? formatTimeDifference(now, first.createdAt) : '';
  const completed = sections.filter(
    (s) => s.message.status === 'completed' && s.parsedTextBlocks.length,
  );
  const latestReport = [...completed].reverse().find(isReportSection);
  const latestExport = latestReport ?? completed.at(-1);

  useEffect(() => {
    const intervalId = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(intervalId);
  }, []);

  return (
    <div className="sticky -mx-4 lg:mx-0 top-0 z-40 bg-light-primary/95 dark:bg-dark-primary/95 backdrop-blur-sm border-b border-light-200/50 dark:border-dark-200/30">
      <div className="px-4 lg:px-6 py-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center min-w-0">
            <Link
              href="/"
              aria-label="New conversation"
              prefetch={false}
              onNavigate={(event) => {
                // A fresh document clears the active conversation even on the home route.
                event.preventDefault();
                window.location.assign(window.location.origin);
              }}
              className="lg:hidden mr-3 p-2 -ml-2 rounded-lg hover:bg-light-secondary dark:hover:bg-dark-secondary transition-colors duration-200"
            >
              <Edit size={18} className="text-black/70 dark:text-white/70" />
            </Link>
            <div className="hidden lg:flex items-center gap-2 text-black/50 dark:text-white/50 min-w-0">
              <Clock size={14} />
              <span className="text-xs whitespace-nowrap">{timeAgo} ago</span>
            </div>
          </div>

          <div className="flex-1 mx-4 min-w-0">
            <h1 className="text-center text-sm font-medium text-black/80 dark:text-white/90 truncate">
              {title || 'New Conversation'}
            </h1>
          </div>

          <div className="flex items-center gap-1 min-w-0">
            {latestExport &&
              sections.at(-1)?.message.status === 'completed' && (
                <Popover className="relative">
                  <PopoverButton
                    aria-label="导出已完成的回答"
                    className="p-2 rounded-lg hover:bg-light-secondary dark:hover:bg-dark-secondary transition-colors duration-200"
                  >
                    <Share
                      size={16}
                      className="text-black/60 dark:text-white/60"
                    />
                  </PopoverButton>
                  <Transition
                    as={Fragment}
                    enter="transition ease-out duration-200"
                    enterFrom="opacity-0 translate-y-1"
                    enterTo="opacity-100 translate-y-0"
                    leave="transition ease-in duration-150"
                    leaveFrom="opacity-100 translate-y-0"
                    leaveTo="opacity-0 translate-y-1"
                  >
                    <PopoverPanel className="absolute right-0 mt-2 w-64 origin-top-right rounded-2xl bg-light-primary dark:bg-dark-primary border border-light-200 dark:border-dark-200 shadow-xl shadow-black/10 dark:shadow-black/30 z-50">
                      <div className="p-3">
                        <div className="mb-2">
                          <p className="text-xs font-medium text-black/40 dark:text-white/40 uppercase tracking-wide">
                            导出
                          </p>
                        </div>
                        <div className="space-y-1">
                          {latestReport ? (
                            <ReportMarkdown menu section={latestReport} />
                          ) : (
                            <button
                              className="w-full flex items-center gap-3 px-3 py-2 text-left rounded-xl hover:bg-light-secondary dark:hover:bg-dark-secondary transition-colors duration-200"
                              onClick={() =>
                                exportAsMarkdown(completed, title || '')
                              }
                            >
                              <FileText size={16} className="text-[#24A0ED]" />
                              <div>
                                <p className="text-sm font-medium text-black dark:text-white">
                                  导出完整对话
                                </p>
                                <p className="text-xs text-black/50 dark:text-white/50">
                                  Markdown (.md)
                                </p>
                              </div>
                            </button>
                          )}
                          <ReportPDF menu section={latestExport} />
                        </div>
                      </div>
                    </PopoverPanel>
                  </Transition>
                </Popover>
              )}
            <DeleteChat
              redirect
              chatId={chatId!}
              chats={[]}
              setChats={() => {}}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default Navbar;
