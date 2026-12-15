import { Dialog, DialogPanel } from '@headlessui/react';
import { ChartCandlestick, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { control, ControlHint } from './controls';

const ChartGallery = dynamic(() => import('../ChartGallery'));

export default function ChartPicker({
  onChoose,
}: {
  onChoose: (question: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ControlHint label="金融图表库">
        <button
          type="button"
          aria-label="金融图表库"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className={control}
        >
          <ChartCandlestick size={18} />
          <span className="hidden sm:inline">图表</span>
        </button>
      </ControlHint>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        className="relative z-[70]"
        aria-label="金融图表库"
      >
        <div className="fixed inset-0 bg-black/50" aria-hidden="true" />
        <div className="fixed inset-0 overflow-y-auto">
          <div className="min-h-full flex items-center justify-center p-3">
            <DialogPanel className="relative w-full min-w-0 max-w-4xl rounded-2xl bg-light-primary dark:bg-dark-primary p-4 sm:p-6">
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setOpen(false)}
                className="absolute right-3 top-3 p-2 text-slate-500 dark:text-slate-400"
              >
                <X size={18} />
              </button>
              <ChartGallery
                onChoose={(question) => {
                  setOpen(false);
                  onChoose(question);
                }}
              />
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>
  );
}
