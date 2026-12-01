import { useEffect, useId, useRef, useState } from 'react';
import { CalendarClock, ChevronDown } from 'lucide-react';

const presets = [
  { days: 1, label: '最近 1 天' },
  { days: 7, label: '最近 7 天' },
  { days: 14, label: '最近 14 天' },
  { days: 30, label: '最近 30 天' },
] as const;

type Days = typeof presets[number]['days'];
type ExactRange = { timeStart: string; timeEnd: string };
export type HumitureTimeRange = { days: Days } | ExactRange;
export const DEFAULT_HUMITURE_RANGE = { days: 1 } as const;
const DAY_MS = 24 * 60 * 60 * 1000;

const dateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function resolveHumitureRange(value: HumitureTimeRange): ExactRange {
  if (!('days' in value)) return value;
  const now = Date.now();
  return {
    timeStart: dateTime.format(now - value.days * DAY_MS).replace(' ', 'T'),
    timeEnd: dateTime.format(now).replace(' ', 'T'),
  };
}

const fieldClass = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';

export function HumitureTimeRangePicker({ value, onChange }: {
  value: HumitureTimeRange;
  onChange: (value: HumitureTimeRange) => void;
}) {
  const id = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ExactRange>(() => resolveHumitureRange(value));
  const [error, setError] = useState('');
  const summary = 'days' in value
    ? presets.find((preset) => preset.days === value.days)?.label
    : value.timeStart.replace('T', ' ') + ' 至 ' + value.timeEnd.replace('T', ' ');

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const commit = (next: HumitureTimeRange) => {
    close();
    onChange(next);
  };

  const applyCustom = () => {
    if (!draft.timeStart || !draft.timeEnd) {
      setError('请填写完整的开始和结束时间');
      return;
    }
    if (Date.parse(draft.timeStart + '+08:00') > Date.parse(draft.timeEnd + '+08:00')) {
      setError('开始时间不能晚于结束时间');
      return;
    }
    commit(draft);
  };

  return (
    <div ref={wrapper} className="relative w-full max-w-lg"
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          close();
        }
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          applyCustom();
        }
      }}>
      <button ref={trigger} type="button" aria-label={'时间范围：' + summary} aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => { setDraft(resolveHumitureRange(value)); setError(''); setOpen(!open); }}
        title={summary}
        className="flex h-9 w-full items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm hover:border-blue-500 focus-visible:outline-2 focus-visible:outline-blue-600">
        <CalendarClock aria-hidden="true" className="size-4 shrink-0 text-blue-700" />
        <span className="min-w-0 flex-1">
          {'days' in value ? (
            <span className="block truncate">{summary}</span>
          ) : (
            <span className="block text-xs leading-tight tabular-nums">
              <span className="block truncate">{value.timeStart.replace('T', ' ')}</span>
              <span className="block truncate">至 {value.timeEnd.replace('T', ' ')}</span>
            </span>
          )}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
      </button>
      {open && (
        <div id={id} role="group" aria-label="选择时间范围" className="absolute left-0 top-full z-30 mt-2 w-[calc(100vw-3.25rem)] max-w-lg rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {presets.map((preset) => (
              <button key={preset.days} type="button" onClick={() => commit({ days: preset.days })}
                aria-pressed={'days' in value && value.days === preset.days}
                className="rounded-md border border-slate-200 px-1.5 py-2 text-xs hover:border-blue-300 hover:bg-blue-50 aria-pressed:border-blue-400 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
                {preset.label}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-slate-600">
              开始时间
              <input type="datetime-local" step={1} value={draft.timeStart} onChange={(e) => setDraft({ ...draft, timeStart: e.target.value })} className={fieldClass} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-slate-600">
              结束时间
              <input type="datetime-local" step={1} value={draft.timeEnd} onChange={(e) => setDraft({ ...draft, timeEnd: e.target.value })} className={fieldClass} />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : <span className="text-xs text-slate-500">北京时间</span>}
            <div className="ml-auto flex items-center gap-1.5">
              <button type="button" onClick={close} className="rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100">取消</button>
              <button type="button" onClick={applyCustom} className="rounded-md bg-blue-700 px-3 py-1.5 text-sm text-white hover:bg-blue-800">应用</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
