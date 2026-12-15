import * as Tooltip from '@radix-ui/react-tooltip';
import type { ReactElement } from 'react';

export const control =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] font-medium text-neutral-600 transition-colors hover:bg-black/5 hover:text-neutral-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 data-[open]:bg-black/5 dark:text-neutral-300 dark:hover:bg-white/10 dark:hover:text-white dark:data-[open]:bg-white/10';

export const menu =
  'z-[65] max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-2xl border border-black/10 bg-light-primary p-1.5 text-sm text-neutral-800 shadow-[0_4px_24px_rgba(0,0,0,.10)] outline-none transition-opacity duration-150 data-[closed]:opacity-0 dark:border-white/10 dark:bg-dark-secondary dark:text-neutral-100 dark:shadow-black/30 motion-reduce:transition-none';

export function ControlHint({
  children,
  label,
}: {
  children: ReactElement;
  label: string;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          collisionPadding={8}
          className="z-[70] rounded-lg bg-neutral-900 px-2.5 py-1.5 text-xs text-white shadow-sm dark:bg-neutral-100 dark:text-neutral-900"
        >
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
