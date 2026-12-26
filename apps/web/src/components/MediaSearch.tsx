/* eslint-disable @next/next/no-img-element */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ImageOff,
  LoaderCircle,
  Play,
  RotateCw,
  type LucideIcon,
} from 'lucide-react';
import Lightbox, { type Render, type Slide } from 'yet-another-react-lightbox';
import 'yet-another-react-lightbox/styles.css';
import { useChat } from '@/lib/hooks/useChat';
import { completedHistory } from '@/lib/hooks/chatStream';
import { resultButtonClass, ResultsDialog } from './MessageSources';

export type MediaSearchProps = {
  query: string;
  sectionIndex: number;
  messageId: string;
};

type MediaResult = {
  url: string;
  title: string;
  img_src: string;
  iframe_src?: string;
};

type Options = {
  kind: 'images' | 'videos';
  label: string;
  icon: LucideIcon;
  toSlide: (result: MediaResult) => Slide | undefined;
  render?: Render;
};

type Item = { result: MediaResult; slide: Slide };

function webUrl(value: unknown) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

function isMediaResult(item: unknown): item is MediaResult {
  return (
    !!item &&
    typeof item === 'object' &&
    'title' in item &&
    typeof item.title === 'string' &&
    'url' in item &&
    webUrl(item.url) &&
    'img_src' in item &&
    webUrl(item.img_src)
  );
}

function Gallery({
  items,
  label,
  render,
}: {
  items: Item[];
  label: string;
  render?: Render;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<number>();
  const slides = useMemo(() => items.map(({ slide }) => slide), [items]);

  return (
    <div ref={root} className="overflow-y-auto overscroll-contain p-5">
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {items.map(({ result, slide }, i) => (
          <li key={i} className="min-w-0">
            <button
              type="button"
              aria-label={`预览${label} · ${result.title}`}
              onClick={() => setPreview(i)}
              className="group relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl bg-light-secondary text-neutral-500 dark:bg-dark-primary"
            >
              <img
                src={result.img_src}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={(event) => {
                  event.currentTarget.hidden = true;
                }}
                className="peer absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:group-hover:scale-105"
              />
              <ImageOff
                size={18}
                aria-hidden
                className="hidden peer-[[hidden]]:block"
              />
              {slide.type === 'video-slide' && (
                <span className="absolute rounded-full bg-black/60 p-2.5 text-white">
                  <Play size={15} fill="currentColor" />
                </span>
              )}
            </button>
            <a
              href={result.url}
              target="_blank"
              rel="noopener noreferrer"
              title={result.title}
              className="mt-2 flex items-start gap-1 text-[13px] hover:text-blue-600 dark:hover:text-blue-400"
            >
              <span className="line-clamp-2 [overflow-wrap:anywhere]">
                {result.title}
              </span>
              <ArrowUpRight size={14} className="mt-0.5 shrink-0" />
            </a>
          </li>
        ))}
      </ul>
      {preview !== undefined && (
        <Lightbox
          open
          close={() => setPreview(undefined)}
          index={preview}
          slides={slides}
          render={render}
          // Mount in the panel so the gallery and its header become inert
          // during preview, while focus remains inside the dialog.
          portal={{ root: () => root.current?.parentElement ?? null }}
          noScroll={{ disabled: true }}
          carousel={{ imageProps: { referrerPolicy: 'no-referrer' } }}
          controller={{ closeOnBackdropClick: true }}
          labels={{
            Previous: '上一个',
            Next: '下一个',
            Close: '关闭预览',
            Lightbox: `${label}预览`,
            'Photo gallery': `${label}列表`,
            '{index} of {total}': '第 {index} 项，共 {total} 项',
          }}
        />
      )}
    </div>
  );
}

export default function MediaSearch({
  query,
  sectionIndex,
  messageId,
  kind,
  label,
  icon: Icon,
  toSlide,
  render,
}: MediaSearchProps & Options) {
  const { chatModelProvider, messages } = useChat();
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>(
    'idle',
  );
  const [items, setItems] = useState<Item[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);

  const search = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus('loading');
    try {
      const response = await fetch(`/api/${kind}`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          chatHistory: completedHistory(messages.slice(0, sectionIndex)),
          chatModel: {
            providerId: chatModelProvider.providerId,
            key: chatModelProvider.key,
          },
        }),
      });
      if (!response.ok) throw new Error();
      const data = (await response.json())[kind];
      if (!Array.isArray(data)) throw new Error();
      if (controller.signal.aborted) return;
      setItems(
        data.filter(isMediaResult).flatMap((result) => {
          const slide = toSlide(result);
          return slide ? [{ result, slide }] : [];
        }),
      );
      setStatus('ready');
    } catch {
      if (!controller.signal.aborted) setStatus('error');
    } finally {
      pending.current = null;
    }
  }, [query, messages, sectionIndex, chatModelProvider, kind, toSlide]);

  useEffect(() => () => pending.current?.abort(), []);

  // The chat hook only prefetches for eligible web turns. Keep the dialog
  // closed and defer loading third-party thumbnails until the user opens it.
  useEffect(() => {
    if (status !== 'idle') return;
    const button = trigger.current;
    button?.addEventListener('vane:prefetch-media', search);
    return () => button?.removeEventListener('vane:prefetch-media', search);
  }, [status, search]);

  return (
    <>
      <button
        ref={trigger}
        id={`search-${kind}-${messageId}`}
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          if (status === 'idle') void search();
        }}
        className={resultButtonClass}
      >
        {status === 'loading' ? (
          <LoaderCircle size={15} className="motion-safe:animate-spin" />
        ) : (
          <Icon size={15} />
        )}
        {label}
        {items.length > 0 && (
          <span className="tabular-nums">{items.length}</span>
        )}
      </button>
      <ResultsDialog
        open={open}
        onClose={() => setOpen(false)}
        title={`相关${label}`}
        count={status === 'ready' ? items.length : undefined}
      >
        {status === 'loading' ? (
          <p
            role="status"
            className="flex items-center justify-center gap-2 py-20 text-sm text-neutral-500 dark:text-neutral-400"
          >
            <LoaderCircle size={16} className="motion-safe:animate-spin" />
            正在搜索{label}…
          </p>
        ) : items.length > 0 ? (
          <Gallery items={items} label={label} render={render} />
        ) : (
          <div className="flex flex-col items-center gap-3 py-16 text-sm text-neutral-500 dark:text-neutral-400">
            <Icon size={24} />
            <p role="status">
              {status === 'error' ? `${label}搜索失败` : `没有找到相关${label}`}
            </p>
            <button
              type="button"
              onClick={search}
              className="inline-flex items-center gap-1.5 rounded-lg border border-light-200 px-3 py-2 hover:bg-light-secondary dark:border-dark-300 dark:hover:bg-dark-300"
            >
              <RotateCw size={14} /> 重新搜索
            </button>
          </div>
        )}
      </ResultsDialog>
    </>
  );
}
