import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CalendarClock, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReportTimeCriteria } from '../../api/humitureReportApi';

const presets = [
  { days: 1, label: '最近 1 天' },
  { days: 7, label: '最近 7 天' },
  { days: 14, label: '最近 14 天' },
  { days: 30, label: '最近 30 天' },
] as const;

type Days = typeof presets[number]['days'];
export type HumitureTimeRange = { today: true } | { days: Days } | ReportTimeCriteria;
export const DEFAULT_HUMITURE_RANGE = { today: true } as const;
const ALL_TIME_RANGE = { allTime: true } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

const dateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function recentRange(days: Days) {
  const now = Date.now();
  return {
    timeStart: dateTime.format(now - days * DAY_MS).replace(' ', 'T'),
    timeEnd: dateTime.format(now).replace(' ', 'T'),
  };
}

function todayRange() {
  const timeEnd = dateTime.format(Date.now()).replace(' ', 'T');
  return { timeStart: timeEnd.slice(0, 10) + 'T00:00:00', timeEnd };
}

export function resolveHumitureRange(value: HumitureTimeRange): ReportTimeCriteria {
  if ('today' in value) return todayRange();
  return 'days' in value ? recentRange(value.days) : value;
}

const fieldClass = 'h-9 w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const shortcutClass = 'rounded-md border border-slate-200 px-1.5 py-2 text-xs hover:border-blue-300 hover:bg-blue-50 aria-pressed:border-blue-400 aria-pressed:bg-blue-50 aria-pressed:text-blue-800';

function rangeDraft(value: HumitureTimeRange) {
  const range = resolveHumitureRange(value);
  const { timeStart, timeEnd } = 'allTime' in range ? todayRange() : range;
  return {
    startDay: timeStart.slice(0, 10),
    endDay: timeEnd.slice(0, 10),
    startClock: timeStart.slice(11),
    endClock: timeEnd.slice(11),
  };
}

function utcDate(day: string) {
  return new Date(day + 'T00:00:00Z');
}

function calendarMonth(day: string) {
  return day.slice(0, 7);
}

export function HumitureTimeRangePicker({ value, onChange }: {
  value: HumitureTimeRange;
  onChange: (value: HumitureTimeRange) => void;
}) {
  const id = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => rangeDraft(value));
  const [focusedDay, setFocusedDay] = useState(draft.endDay);
  const month = calendarMonth(focusedDay);
  const firstDay = utcDate(month + '-01');
  const leadingDays = (firstDay.getUTCDay() + 6) % 7;
  const monthEnd = new Date(firstDay);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const monthLabel = firstDay.getUTCFullYear() + ' 年 ' + (firstDay.getUTCMonth() + 1) + ' 月';
  const [error, setError] = useState('');
  const summary = 'today' in value ? '今日' : 'allTime' in value ? '全部时间' : 'days' in value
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
    if (!draft.startDay || !draft.endDay || !draft.startClock || !draft.endClock) {
      setError('请填写完整的开始和结束时间');
      return;
    }
    const timeStart = draft.startDay + 'T' + draft.startClock;
    const timeEnd = draft.endDay + 'T' + draft.endClock;
    if (Date.parse(timeStart + '+08:00') > Date.parse(timeEnd + '+08:00')) {
      setError('开始时间不能晚于结束时间');
      return;
    }
    commit({ timeStart, timeEnd });
  };

  const chooseDate = (day: string) => {
    setError('');
    setFocusedDay(day);
    if (draft.endDay) {
      setDraft({ ...draft, startDay: day, endDay: '' });
    } else if (day < draft.startDay) {
      setDraft({ ...draft, startDay: day, endDay: draft.startDay });
    } else {
      setDraft({ ...draft, endDay: day });
    }
  };

  const moveMonth = (delta: number) => {
    const next = new Date(firstDay);
    next.setUTCMonth(next.getUTCMonth() + delta);
    setFocusedDay(next.toISOString().slice(0, 10));
  };

  const handleDayKeys = (event: KeyboardEvent<HTMLButtonElement>, day: string) => {
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = new Date(utcDate(day).getTime() + offset * DAY_MS).toISOString().slice(0, 10);
    setFocusedDay(next);
    window.requestAnimationFrame(() => document.getElementById(id + '-day-' + next)?.focus());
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
        onClick={() => {
          const next = rangeDraft(value);
          setDraft(next);
          setFocusedDay(next.endDay);
          setError('');
          setOpen(!open);
        }}
        title={summary}
        className="flex h-9 w-full items-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-left text-sm hover:border-blue-500 focus-visible:outline-2 focus-visible:outline-blue-600">
        <CalendarClock aria-hidden="true" className="size-4 shrink-0 text-blue-700" />
        <span className="min-w-0 flex-1">
          {'timeStart' in value ? (
            <span className="block text-xs leading-tight tabular-nums">
              <span className="block truncate">{value.timeStart.replace('T', ' ')}</span>
              <span className="block truncate">至 {value.timeEnd.replace('T', ' ')}</span>
            </span>
          ) : <span className="block truncate">{summary}</span>}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-slate-500" />
      </button>
      {open && (
        <div id={id} role="group" aria-label="选择时间范围" className="absolute left-0 top-full z-30 mt-2 max-h-[calc(100dvh-9rem)] w-[calc(100vw-3.25rem)] max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-6">
            <button type="button" onClick={() => commit(DEFAULT_HUMITURE_RANGE)}
              aria-pressed={'today' in value} className={shortcutClass}>
              今日
            </button>
            {presets.map((preset) => (
              <button key={preset.days} type="button" onClick={() => commit({ days: preset.days })}
                aria-pressed={'days' in value && value.days === preset.days}
                className={shortcutClass}>
                {preset.label}
              </button>
            ))}
            <button type="button" onClick={() => commit(ALL_TIME_RANGE)}
              aria-pressed={'allTime' in value} className={shortcutClass}>
              全部时间
            </button>
          </div>
          <div role="group" aria-label="选择开始和结束日期" className="mt-3 border-t border-slate-100 pt-2">
            <div className="flex items-center justify-between gap-2">
              <button type="button" aria-label="上个月" onClick={() => moveMonth(-1)}
                className="grid size-8 place-items-center rounded-md text-slate-600 hover:bg-slate-100 focus-visible:outline-blue-600">
                <ChevronLeft className="size-4" aria-hidden="true" />
              </button>
              <span className="text-sm font-semibold tabular-nums text-slate-900">{monthLabel}</span>
              <button type="button" aria-label="下个月" onClick={() => moveMonth(1)}
                className="grid size-8 place-items-center rounded-md text-slate-600 hover:bg-slate-100 focus-visible:outline-blue-600">
                <ChevronRight className="size-4" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-1 grid grid-cols-7 text-center">
              {weekdays.map((day) => <span key={day} aria-hidden="true" className="py-1 text-xs text-slate-500">{day}</span>)}
              {Array.from({ length: leadingDays }, (_, index) => <span key={'blank-' + index} aria-hidden="true" />)}
              {Array.from({ length: monthEnd.getUTCDate() }, (_, index) => {
                const day = index + 1;
                const date = month + '-' + String(day).padStart(2, '0');
                const endpoint = date === draft.startDay || date === draft.endDay;
                const interior = Boolean(draft.endDay && date > draft.startDay && date < draft.endDay);
                return (
                  <button key={date} id={id + '-day-' + date} type="button" aria-label={date} aria-pressed={endpoint}
                    tabIndex={focusedDay === date ? 0 : -1} onClick={() => chooseDate(date)} onKeyDown={(event) => handleDayKeys(event, date)}
                    className={'h-8 rounded-md text-sm tabular-nums focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-blue-600 ' + (
                      endpoint ? 'bg-blue-700 font-medium text-white' : interior ? 'bg-blue-50 text-blue-900' : 'text-slate-700 hover:bg-slate-100'
                    )}>
                    {day}
                  </button>
                );
              })}
            </div>
            <p aria-live="polite" className="mt-2 text-xs text-slate-600">{draft.endDay ? '先选开始日期，再选结束日期' : '请选择结束日期'}</p>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-slate-600">
              <span>开始时间 <span className="block text-slate-500 sm:inline">{draft.startDay}</span></span>
              <input type="time" step={1} value={draft.startClock} onChange={(e) => setDraft({ ...draft, startClock: e.target.value })} className={fieldClass} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-slate-600">
              <span>结束时间 <span className="block text-slate-500 sm:inline">{draft.endDay || '待选择'}</span></span>
              <input type="time" step={1} value={draft.endClock} onChange={(e) => setDraft({ ...draft, endClock: e.target.value })} className={fieldClass} />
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
