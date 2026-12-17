import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { ArrowUp, LoaderCircle, Paperclip, Telescope, X } from 'lucide-react';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import TextareaAutosize from 'react-textarea-autosize';
import { cn } from '@/lib/utils';
import { useChat } from '@/lib/hooks/useChat';
import Attach from './MessageInputActions/Attach';
import ChartPicker from './MessageInputActions/ChartPicker';
import ModelSelector from './MessageInputActions/ChatModelSelector';
import Sources from './MessageInputActions/Sources';
import { ControlHint } from './MessageInputActions/controls';

export interface MessageInputHandle {
  insertPrompt: (text: string) => void;
}

const MessageInput = forwardRef<MessageInputHandle, { initial?: boolean }>(
  function MessageInput({ initial = false }, ref) {
    const { loading, sendMessage, files, setFiles } = useChat();
    const [message, setMessage] = useState('');
    const input = useRef<HTMLTextAreaElement>(null);
    const sendLabel = loading ? '正在生成回答' : '发送消息';

    const insertPrompt = (text: string) => {
      setMessage((draft) => (draft.trim() ? draft + '\n' + text : text));
      input.current?.focus();
    };
    useImperativeHandle(ref, () => ({ insertPrompt }));

    useEffect(() => {
      const focusInput = (event: KeyboardEvent) => {
        if (
          event.key !== '/' ||
          event.isComposing ||
          event.defaultPrevented ||
          event.altKey ||
          event.metaKey ||
          event.ctrlKey ||
          document.activeElement?.closest(
            'input, textarea, select, [contenteditable], [role="dialog"], [role="listbox"]',
          )
        )
          return;
        event.preventDefault();
        input.current?.focus();
      };
      if (initial && window.matchMedia('(pointer: fine)').matches) {
        input.current?.focus({ preventScroll: true });
      }
      document.addEventListener('keydown', focusInput);
      return () => document.removeEventListener('keydown', focusInput);
    }, [initial]);

    const submit = () => {
      if (!loading && sendMessage(message)) setMessage('');
    };

    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className={cn(
          'w-full rounded-[24px] border border-black/[.13] bg-light-primary p-2.5 shadow-[0_2px_5px_rgba(0,0,0,.04),0_6px_24px_rgba(0,0,0,.035)] transition-[border-color,box-shadow] focus-within:border-black/25 dark:border-white/15 dark:bg-dark-secondary dark:shadow-black/15 dark:focus-within:border-white/30 sm:p-3',
          initial ? 'pt-4 sm:pt-5' : 'pt-3.5 sm:pt-4',
        )}
      >
        {files.length > 0 && (
          <ul
            aria-label="对话附件"
            className="mb-2 flex gap-1.5 overflow-x-auto px-1 pb-1"
          >
            {files.map((file) => (
              <li
                key={file.fileId}
                className="flex max-w-[75%] shrink-0 items-center gap-1 rounded-xl bg-light-secondary pl-2.5 text-xs text-neutral-700 dark:bg-white/10 dark:text-neutral-200 sm:max-w-52"
              >
                <Paperclip size={14} className="shrink-0" />
                <span title={file.fileName} className="truncate">
                  {file.fileName}
                </span>
                <button
                  type="button"
                  aria-label={`移除附件 ${file.fileName}`}
                  onClick={() =>
                    setFiles(
                      files.filter((item) => item.fileId !== file.fileId),
                    )
                  }
                  className="rounded-full p-2 hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <TextareaAutosize
          ref={input}
          value={message}
          minRows={initial ? 2 : 1}
          maxRows={8}
          aria-label={initial ? '输入问题' : '输入追问'}
          aria-keyshortcuts="/"
          placeholder={
            initial
              ? '输入一个主题，例如“中国半导体”…'
              : '继续追问，或研究一个新主题…'
          }
          className="block max-h-[30dvh] w-full resize-none bg-transparent px-2 text-base leading-6 text-neutral-900 outline-none placeholder:text-neutral-500 dark:text-neutral-100 dark:placeholder:text-neutral-400"
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229
            )
              return;
            event.preventDefault();
            submit();
          }}
        />
        {initial && (
          <p className="mt-2 px-2 text-xs leading-5 text-neutral-500 dark:text-neutral-400">
            只写主题也可以。系统会拆解问题、多轮查证并撰写研报，耗时和模型用量较高。
          </p>
        )}
        <TooltipProvider delayDuration={350}>
          <div
            className={cn(
              'flex items-center gap-0.5 sm:gap-1',
              initial ? 'mt-5' : 'mt-3.5',
            )}
          >
            <Attach />
            <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-blue-500/10 px-2 text-[13px] font-medium text-blue-700 dark:text-blue-300">
              <Telescope size={16} aria-hidden="true" />
              <span className="max-[390px]:sr-only">深度研究</span>
            </span>
            <Sources initial={initial} />
            <ChartPicker onChoose={insertPrompt} />
            <ModelSelector initial={initial} />
            <ControlHint label="发送（Enter），换行（Shift + Enter）">
              <button
                type="submit"
                aria-label={sendLabel}
                disabled={!message.trim() || loading}
                className="ml-1 flex size-9 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-white transition-colors enabled:hover:bg-neutral-700 disabled:cursor-default disabled:bg-neutral-300 dark:bg-white dark:text-neutral-900 dark:enabled:hover:bg-neutral-200 dark:disabled:bg-neutral-600 dark:disabled:text-neutral-300"
              >
                {loading ? (
                  <LoaderCircle
                    size={18}
                    className="motion-safe:animate-spin"
                  />
                ) : (
                  <ArrowUp size={20} strokeWidth={2.3} />
                )}
              </button>
            </ControlHint>
          </div>
        </TooltipProvider>
      </form>
    );
  },
);

export default MessageInput;
