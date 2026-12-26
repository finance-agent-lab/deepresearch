import type { Section } from '@/lib/hooks/useChat';
import { isReportSection } from './ReportMarkdown';
import { useState } from 'react';
import { FileDown, LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';
import { downloadFile, reportTitle } from './downloadFile';

export default function ReportPDF({
  section,
  menu = false,
}: {
  section?: Section;
  menu?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!section || !isReportSection(section)) return null;
  const { messageId, chatId } = section.message;
  const digest = section.message.responseBlocks.find(
    (b) => b.type === 'reportReview',
  )?.digest;
  const title = reportTitle(section.parsedTextBlocks.join('\n'));
  async function download() {
    setBusy(true);
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId, messageId, digest }),
      });
      if (res.status === 422) {
        const reason = res.headers
          .get('content-type')
          ?.includes('application/json')
          ? (await res.json()).code
          : undefined;
        toast.error(
          reason === 'INVALID_CHART'
            ? '报告中的图表未通过核验，无法导出完整 PDF。'
            : '报告正文或来源与终审版本不符，无法导出。',
        );
        return;
      }
      if (res.status === 413) {
        toast.error('报告超出 PDF 排版上限，请导出完整 Markdown。');
        return;
      }
      if (
        !res.ok ||
        !res.headers.get('content-type')?.includes('application/pdf')
      )
        throw new Error();
      downloadFile(title + '.pdf', await res.blob());
    } catch {
      toast.error('研报 PDF 生成失败，请检查图表和 Chromium 服务后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={download}
      title="导出本篇正文、图表和引用资料清单"
      className={
        'flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 hover:bg-light-secondary dark:hover:bg-dark-secondary text-sm font-medium disabled:opacity-60 ' +
        (menu ? 'w-full text-left' : 'text-sky-700 dark:text-sky-400')
      }
    >
      {busy ? (
        <LoaderCircle size={16} className="animate-spin" />
      ) : (
        <FileDown size={16} />
      )}
      {busy ? '正在排版…' : '导出研报 PDF'}
    </button>
  );
}
