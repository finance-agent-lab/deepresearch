import type { Section } from '@/lib/hooks/useChat';
import { useState } from 'react';
import { FileDown, LoaderCircle } from 'lucide-react';
import { toast } from 'sonner';

export default function ReportPDF({
  section,
  menu = false,
}: {
  section?: Section;
  menu?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (
    !section ||
    section.message.status !== 'completed' ||
    !section.parsedTextBlocks.length
  )
    return null;
  const { messageId, chatId } = section.message;
  const title =
    section.parsedTextBlocks.join('\n').match(/《([^》\n]{2,110})》/)?.[1] ||
    '研究报告';
  async function download() {
    setBusy(true);
    try {
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId, messageId }),
      });
      if (
        !res.ok ||
        !res.headers.get('content-type')?.includes('application/pdf')
      )
        throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = title.replace(/[\\/:*?"<>|]/g, '-') + '.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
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
        'flex items-center gap-2 rounded-xl px-3 py-2 hover:bg-light-secondary dark:hover:bg-dark-secondary text-sm font-medium disabled:opacity-60 ' +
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
