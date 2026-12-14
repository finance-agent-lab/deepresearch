'use client';

import { Toaster } from 'sonner';
import type { UIConfigSections } from '@/lib/config/types';
import SetupConfig from './SetupConfig';

export default function SetupWizard(_props: {
  configSections: UIConfigSections;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-light-primary dark:bg-dark-primary">
      <SetupConfig />
      <Toaster />
    </main>
  );
}
