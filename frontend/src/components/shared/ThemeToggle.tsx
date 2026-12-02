import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const nextTheme = theme === 'light' ? 'dark' : 'light';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={`切换到${nextTheme === 'dark' ? '深色' : '浅色'}模式`}
      title={`切换到${nextTheme === 'dark' ? '深色' : '浅色'}模式`}
      aria-pressed={theme === 'dark'}
      className="fixed right-4 top-4 z-[100] inline-flex size-10 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-700 shadow-lg shadow-slate-900/15 transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
    >
      {theme === 'dark'
        ? <Sun className="size-4" aria-hidden="true" />
        : <Moon className="size-4" aria-hidden="true" />}
    </button>
  );
}
