import { Check, CopyIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { Section } from '@/lib/hooks/useChat';
import { answerText } from '@/lib/hooks/chatStream';
import { publicAnswerText, sourceReference } from '@/lib/utils/answerMarkdown';

const Copy = ({ section }: { section: Section }) => {
  const [copied, setCopied] = useState(false);

  return (
    <button
      title={copied ? '已复制' : '复制回答'}
      aria-label={copied ? '已复制' : '复制回答'}
      onClick={async () => {
        const sources = section.message.responseBlocks.flatMap((b) =>
          b.type === 'source' ? b.data : [],
        );

        const initialMessage = publicAnswerText(
          answerText(section.message.responseBlocks),
        );

        const contentToCopy = `${initialMessage}${
          sources.length > 0
            ? `\n\n检索资料\n${sources
                .map((s, i) => {
                  const ref = sourceReference(s);
                  return `[${i + 1}] ${ref ? [ref.title, ref.detail, ref.href].filter(Boolean).join(' · ') : '来源待核'}`;
                })
                .join(`\n`)}`
            : ''
        }`;

        try {
          await navigator.clipboard.writeText(contentToCopy);
        } catch {
          toast.error('无法写入剪贴板，请手动复制。');
          return;
        }

        setCopied(true);
        setTimeout(() => setCopied(false), 1000);
      }}
      className="icon-button size-8"
    >
      {copied ? <Check size={16} /> : <CopyIcon size={16} />}
    </button>
  );
};

export default Copy;
