import { Dialog, DialogPanel } from '@headlessui/react';
import { ChartCandlestick, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useState } from 'react';

const ChartGallery = dynamic(() => import('../ChartGallery'));

export default function ChartPicker({
  onChoose,
}: {
  onChoose: (question: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title="金融图表库"
        aria-label="金融图表库"
        onClick={() => setOpen(true)}
        className="p-2 text-black/50 dark:text-white/50 hover:text-sky-500 rounded-xl hover:bg-light-200 dark:hover:bg-dark-200"
      >
        <ChartCandlestick size={18} />
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        className="relative z-50"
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
