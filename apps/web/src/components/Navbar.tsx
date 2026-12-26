import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown, Download, FileText, SquarePen } from 'lucide-react';
import Today from './Today';
import DeleteChat from './DeleteChat';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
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

export function NewConversation({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <Link
      href="/"
      prefetch={false}
      className={className}
      aria-label="新对话"
      onNavigate={(event) => {
        // A new document also resets an unsent draft and a chat promoted by history.replaceState.
        event.preventDefault();
        window.location.assign(window.location.origin);
      }}
    >
      {children}
    </Link>
  );
}

const Navbar = () => {
  const { sections, chatId } = useChat();
  const first = sections[0]?.message;
  const title = first?.query || '新对话';
  const completed = sections.filter(
    (s) => s.message.status === 'completed' && s.parsedTextBlocks.length,
  );
  const latestReport = [...completed].reverse().find(isReportSection);

  if (!first)
    return (
      <>
        <span className="mr-auto text-sm font-medium">{title}</span>
        <Today />
      </>
    );

  return (
    <>
      <Popover className="relative mr-auto min-w-0">
        <PopoverButton
          title="跳转到问题"
          className="flex max-w-full items-center gap-2 rounded-lg p-2 text-sm font-medium hover:bg-light-secondary dark:hover:bg-dark-secondary"
        >
          <span className="truncate">{title}</span>
          <ChevronDown size={14} className="shrink-0 text-neutral-500" />
        </PopoverButton>
        <PopoverPanel
          anchor={{ to: 'bottom start', gap: 6, padding: 12 }}
          className="z-40 max-h-[55dvh] w-[min(90vw,380px)] overflow-y-auto rounded-2xl border border-light-200 bg-light-primary p-1.5 shadow-lg dark:border-dark-200 dark:bg-dark-secondary"
        >
          {({ close }) => (
            <>
              <p className="px-3 py-2 text-xs text-neutral-500 dark:text-neutral-400">
                对话大纲
              </p>
              {sections.map(({ message }, index) => (
                <button
                  key={message.messageId}
                  className="flex w-full items-baseline gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10"
                  onClick={() => {
                    close();
                    document
                      .getElementById('turn-' + message.messageId)
                      ?.scrollIntoView({ block: 'start' });
                  }}
                >
                  <span className="font-mono text-xs text-neutral-500 dark:text-neutral-400">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="line-clamp-2 [overflow-wrap:anywhere]">
                    {message.query}
                  </span>
                </button>
              ))}
            </>
          )}
        </PopoverPanel>
      </Popover>
      <div className="flex shrink-0 items-center gap-0.5">
        <NewConversation className="icon-button lg:hidden">
          <SquarePen size={17} />
        </NewConversation>
        {completed.length > 0 &&
          sections.at(-1)?.message.status === 'completed' && (
            <Popover className="relative">
              <PopoverButton
                aria-label="导出已完成的回答"
                title="导出已完成的回答"
                className="icon-button w-auto gap-2 px-2.5 text-[13px]"
              >
                <Download size={16} />
                <span className="hidden sm:inline">导出</span>
              </PopoverButton>
              <PopoverPanel className="absolute right-0 z-40 mt-2 w-52 rounded-2xl border border-light-200 bg-light-primary p-1.5 shadow-lg dark:border-dark-200 dark:bg-dark-secondary">
                {latestReport ? (
                  <ReportMarkdown menu section={latestReport} />
                ) : (
                  <button
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-medium hover:bg-black/5 dark:hover:bg-white/10"
                    onClick={() =>
                      exportAsMarkdown(completed, title.slice(0, 60))
                    }
                  >
                    <FileText size={16} />
                    导出完整对话
                  </button>
                )}
                <ReportPDF menu section={latestReport} />
              </PopoverPanel>
            </Popover>
          )}
        {chatId && sections.at(-1)?.message.status !== 'answering' && (
          <DeleteChat redirect chatId={chatId} />
        )}
      </div>
    </>
  );
};

export default Navbar;
