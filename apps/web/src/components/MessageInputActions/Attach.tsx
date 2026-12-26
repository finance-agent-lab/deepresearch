'use client';

import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { LoaderCircle, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useChat } from '@/lib/hooks/useChat';
import {
  acceptedFiles,
  inspectBatch,
  attachmentSelection,
  type UploadedFile,
  uploadForm,
  uploadPdfNote,
  uploadResult,
  visualNotice,
} from '@/lib/hooks/uploadBatch';

import { control, ControlHint } from './controls';

export default function Attach() {
  const { files } = useChat();
  const [open, setOpen] = useState(false);
  const title = files.length ? `管理附件（${files.length}）` : '添加文档或图片';
  return (
    <>
      <ControlHint label={title}>
        <button
          type="button"
          aria-label={title}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className={control}
        >
          <Plus size={20} />
        </button>
      </ControlHint>
      {open && <AttachmentDialog close={() => setOpen(false)} />}
    </>
  );
}

function AttachmentDialog({ close }: { close: () => void }) {
  const { files, setFiles } = useChat();
  const picker = useRef<HTMLInputElement>(null);
  const request = useRef<AbortController | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [selected, setSelected] = useState<File[]>([]);
  const [pending, setPending] = useState<UploadedFile[]>([]);
  const pendingSelection = attachmentSelection(files, pending);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [failure, setFailure] = useState('');
  const { hasImages, supportsVision, error } = inspectBatch(selected);
  const vision = available === true && supportsVision && consent;

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/uploads', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => res.ok && (await res.json())?.vision === true)
      .catch(() => false)
      .then((enabled) => {
        if (!controller.signal.aborted) setAvailable(enabled);
      });
    return () => {
      controller.abort();
      request.current?.abort();
    };
  }, []);

  const select = (next: File[]) => {
    setSelected(next);
    setConsent(false);
    setFailure('');
    setResult('');
  };

  const include = (batch: UploadedFile[]) => {
    const { files: merged, excess } = attachmentSelection(files, batch);
    if (excess) {
      // A successful vision result must remain usable without a second
      // upload and another model call while the user frees a slot.
      setPending(batch);
      return;
    }
    const added = merged.length - files.length;
    const repeated = batch.length - added;
    setFiles(merged);
    setPending([]);
    setResult(
      '已添加 ' +
        added +
        ' 个附件。' +
        (repeated ? '已合并 ' + repeated + ' 个重复附件。' : ''),
    );
  };

  const upload = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailure('');
    setResult('');
    try {
      const response = await fetch('/api/uploads', {
        method: 'POST',
        body: uploadForm(selected, available === true, consent),
        signal: controller.signal,
      });
      const batch = await uploadResult(response, selected);
      if (controller.signal.aborted) return;
      include(batch.files);
      setSelected([]);
      if (batch.failures.length)
        setFailure(`以下文件未添加。
${batch.failures.join('\n')}`);
    } catch (err) {
      if (!controller.signal.aborted)
        setFailure(err instanceof Error ? err.message : '上传失败，请重试。');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setConsent(false);
        setBusy(false);
      }
    }
  };

  return (
    <Dialog open onClose={close} className="relative z-[70]">
      <div className="fixed inset-0 bg-black/40" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-3">
        <DialogPanel className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-light-primary p-5 text-sm text-black dark:bg-dark-primary dark:text-white shadow-xl">
          <div className="flex items-center justify-between">
            <DialogTitle className="font-medium text-base">
              对话附件
            </DialogTitle>
            <button
              type="button"
              aria-label="关闭"
              className="p-2"
              onClick={close}
            >
              <X size={18} />
            </button>
          </div>
          <p className="mt-1 text-xs leading-5 text-black/60 dark:text-white/60">
            PDF、DOCX、TXT、PNG、JPEG、WebP
            <br />
            每次研究最多 8 个不同附件。每批共 64 MiB，单张图片最多 12 MiB。
            <br />
            研究时，所选附件的完整正文和识别结果可能分批发送给 OpenAI。
          </p>
          <input
            ref={picker}
            hidden
            type="file"
            accept={acceptedFiles}
            multiple
            disabled={busy}
            onChange={({ currentTarget }) => {
              if (currentTarget.files?.length)
                select(Array.from(currentTarget.files));
              currentTarget.value = '';
            }}
          />
          <button
            type="button"
            disabled={busy || !!pending.length}
            onClick={() => picker.current?.click()}
            className="mt-4 flex w-full items-center justify-center gap-1 rounded-xl border border-dashed border-sky-500/60 py-3 text-sky-700 dark:text-sky-400 disabled:opacity-50"
          >
            <Plus size={16} />
            {selected.length ? '重新选择文件' : '选择文件'}
          </button>
          {selected.length > 0 && (
            <ul aria-label="待上传" className="mt-2 max-h-36 overflow-y-auto">
              {selected.map((file, i) => (
                <li key={i} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={file.name}>
                    {file.name}
                  </span>
                  <span className="text-xs opacity-70">
                    {file.size < 1024 * 1024
                      ? `${Math.ceil(file.size / 1024)} KiB`
                      : `${(file.size / 1024 / 1024).toFixed(1)} MiB`}
                  </span>
                  <button
                    type="button"
                    className="p-2"
                    disabled={busy}
                    aria-label={`移除待上传文件 ${file.name}`}
                    onClick={() =>
                      select(selected.filter((_, index) => index !== i))
                    }
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {pending.length > 0 && (
            <div className="mt-3">
              <p role="status" className="text-sm">
                {pendingSelection.excess
                  ? '本批已上传，请移除 ' +
                    pendingSelection.excess +
                    ' 个附件后加入对话。'
                  : '本批已上传，可加入对话。'}
              </p>
              <ul
                aria-label="已上传，待加入对话"
                className="mt-2 max-h-36 overflow-y-auto"
              >
                {pending.map((file, i) => (
                  <li key={file.fileId} className="flex items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate"
                      title={file.fileName}
                    >
                      {file.fileName}
                    </span>
                    <button
                      type="button"
                      className="p-2"
                      aria-label={'移除待加入文件 ' + file.fileName}
                      onClick={() =>
                        setPending(pending.filter((_, index) => index !== i))
                      }
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!pending.length && (!selected.length || supportsVision) && (
            <label className="mt-4 flex gap-2 rounded-xl bg-light-secondary dark:bg-dark-secondary p-3">
              <input
                type="checkbox"
                checked={vision}
                disabled={busy || !supportsVision || !available}
                className="mt-1 shrink-0"
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                本批启用 OpenAI 视觉识别
                <span className="mt-1 block text-xs leading-5 text-black/70 dark:text-white/70">
                  勾选并上传后，图片及 PDF 中选取的图表页、扫描页会整页发送给
                  OpenAI。上传图片需勾选，PDF 可只读原文。
                  {available === null && ' 正在检查服务…'}
                  {available === false && ' 服务不可用，请检查服务端配置。'}
                </span>
              </span>
            </label>
          )}
          <div role="status" className="mt-3 break-words text-sm">
            {busy
              ? vision
                ? '正在上传并识别，请保持窗口打开…'
                : '正在上传并解析，请保持窗口打开…'
              : result}
          </div>
          <div
            role="alert"
            className="whitespace-pre-line break-words text-sm text-amber-700 dark:text-amber-400"
          >
            {error || failure}
          </div>
          {files.length > 0 && (
            <div className="mt-3 border-t border-light-200 pt-3 dark:border-dark-200">
              <div className="flex justify-between text-xs">
                <span>已添加 · {files.length}</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setFiles([]);
                    setResult('');
                  }}
                >
                  清空附件
                </button>
              </div>
              <ul className="mt-1 max-h-44 overflow-y-auto">
                {files.map((file) => {
                  const note = [uploadPdfNote(file), visualNotice(file.visual)]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <li
                      key={file.fileId}
                      className="flex items-center gap-2 py-1"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate" title={file.fileName}>
                          {file.fileName}
                        </p>
                        {note && (
                          <p className="text-xs leading-5 text-amber-700 dark:text-amber-400">
                            {note}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        className="p-2"
                        aria-label={`移除附件 ${file.fileName}`}
                        onClick={() => {
                          setFiles(
                            files.filter((f) => f.fileId !== file.fileId),
                          );
                          setResult('');
                        }}
                      >
                        <X size={14} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div className="mt-4 flex justify-end gap-3">
            {(selected.length > 0 || pending.length > 0) && (
              <button type="button" className="px-2" onClick={close}>
                {busy ? '停止等待' : pending.length ? '放弃本批' : '取消'}
              </button>
            )}
            <button
              type="button"
              className="flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-white disabled:opacity-50"
              disabled={
                busy ||
                !!error ||
                (hasImages && !vision) ||
                !!pendingSelection.excess
              }
              onClick={
                pending.length
                  ? () => include(pending)
                  : selected.length
                    ? upload
                    : close
              }
            >
              {busy && <LoaderCircle size={16} className="animate-spin" />}
              {pending.length
                ? '加入对话'
                : !selected.length
                  ? '完成'
                  : vision
                    ? '上传并识别'
                    : '上传'}
            </button>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
