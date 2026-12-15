'use client';

import { Sun, Moon } from 'lucide-react';
import { useTheme } from 'next-themes';

export default function ThemeToggle() {
  const { setTheme, resolvedTheme } = useTheme();
  return (
    <button
      type="button"
      aria-label="切换明暗主题"
      title="切换明暗主题"
      className="icon-button shrink-0"
      onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
    >
      <Sun size={18} className="hidden dark:block" />
      <Moon size={17} className="dark:hidden" />
    </button>
  );
}
