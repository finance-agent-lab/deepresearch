import { Check, ClipboardList } from 'lucide-react';
import { useState } from 'react';
import type { Section } from '@/lib/hooks/useChat';
import { sourceReference } from '@/lib/utils/answerMarkdown';

const Copy = ({ section }: { section: Section }) => {
  const [copied, setCopied] = useState(false);

  return (
    <button
      onClick={() => {
        const sources = section.message.responseBlocks.flatMap((b) =>
          b.type === 'source' ? b.data : [],
        );

        const initialMessage = section.message.responseBlocks
          .filter((block) => block.type === 'text')
          .map((block) => block.data)
          .join('\n\n');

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

        navigator.clipboard.writeText(contentToCopy);

        setCopied(true);
        setTimeout(() => setCopied(false), 1000);
      }}
      className="p-2 text-black/70 dark:text-white/70 rounded-full hover:bg-light-secondary dark:hover:bg-dark-secondary transition duration-200 hover:text-black dark:hover:text-white"
    >
      {copied ? <Check size={16} /> : <ClipboardList size={16} />}
    </button>
  );
};

export default Copy;
