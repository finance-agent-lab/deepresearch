import { FileText } from 'lucide-react';
import type { Section } from '@/lib/hooks/useChat';
import { answerText } from '@/lib/hooks/chatStream';
import { isResearchReport } from '@/lib/prompts/search/report';
import { illustratedReport } from './illustratedReport';
import { downloadFile, reportTitle } from './downloadFile';

export function isReportSection({ message, parsedTextBlocks }: Section) {
  return (
    message.status === 'completed' &&
    parsedTextBlocks.length > 0 &&
    (message.responseBlocks.some((b) => b.type === 'reportReview') ||
      message.optimizationMode === 'deepResearch' ||
      isResearchReport(message.query) ||
      parsedTextBlocks.some((t) => t.includes('执行摘要')))
  );
}

export default function ReportMarkdown({
  section,
  menu = false,
}: {
  section: Section;
  menu?: boolean;
}) {
  if (!isReportSection(section)) return null;

  function download() {
    const blocks = section.message.responseBlocks;
    const text = answerText(blocks);
    const sources = blocks.flatMap((b) => (b.type === 'source' ? b.data : []));
    downloadFile(
      reportTitle(text) + '.md',
      new Blob([illustratedReport(text, sources)], {
        type: 'text/markdown;charset=utf-8',
      }),
    );
  }

  const buttonClass =
    'flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium hover:bg-light-secondary dark:hover:bg-dark-secondary ' +
    (menu ? 'w-full text-left' : 'text-sky-700 dark:text-sky-400');
  return (
    <button
      type="button"
      className={buttonClass}
      onClick={download}
      title="下载含内嵌图表、图表代码和编号来源的 Markdown"
    >
      <FileText size={16} />
      导出 Markdown
    </button>
  );
}
