'use client';

import { useState } from 'react';
import { Toaster } from 'sonner';
import { UIConfigSections } from '@/lib/config/types';
import SetupConfig from './SetupConfig';

export default function SetupWizard({
  configSections,
}: {
  configSections: UIConfigSections;
}) {
  const [setupState, setSetupState] = useState(2);
  return (
    <main className="flex min-h-dvh items-center justify-center bg-light-primary dark:bg-dark-primary">
      <SetupConfig
        configSections={configSections}
        setupState={setupState}
        setSetupState={setSetupState}
      />
      <Toaster />
    </main>
  );
}
