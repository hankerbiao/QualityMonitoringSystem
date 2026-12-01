import { CalendarDays, ChevronDown, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { dateRangePresets, type DateRange } from '../../utils/dateRange';
import { MonthQuickPicker } from './MonthQuickPicker';
import { useFloatingFilter } from './useFloatingFilter';

type DateRangeAccent = 'teal' | 'blue';

const accents: Record<DateRangeAccent, {
  icon: string;
  trigger: string;
  selected: string;
  presetActive: string;
  presetIdle: string;
  dateFocus: string;
  confirm: string;
  month: 'emerald' | 'blue';
}> = {
  teal: {
    icon: 'text-teal-700',
    trigger: 'hover:border-teal-400 focus:border-teal-600 focus:ring-teal-100',
    selected: 'text-teal-700',
    presetActive: 'border-teal-500 bg-teal-50 font-semibold text-teal-800',
    presetIdle: 'border-slate-200 text-slate-600 hover:border-teal-300 hover:bg-teal-50',
    dateFocus: 'focus:border-teal-500 focus:ring-teal-100',
    confirm: 'bg-teal-700 hover:bg-teal-800',
    month: 'emerald',
  },
  blue: {
    icon: 'text-blue-600',
    trigger: 'hover:border-blue-400 focus:border-blue-500 focus:ring-blue-100',
    selected: 'text-blue-700',
    presetActive: 'border-blue-600 bg-blue-50 font-semibold text-blue-800',
    presetIdle: 'border-slate-200 text-slate-600 hover:border-blue-300 hover:bg-blue-50',
    dateFocus: 'focus:border-blue-500 focus:ring-blue-100',
    confirm: 'bg-blue-600 hover:bg-blue-700',
    month: 'blue',
  },
};

interface DateRangePickerProps extends DateRange {
  label: string;
  labelHelp?: ReactNode;
  disabled?: boolean;
  allowOpenEnded?: boolean;
  accent?: DateRangeAccent;
  floating?: boolean;
  onChange: (from: string, to: string) => void;
}

export function DateRangePicker({ label, labelHelp, from, to, disabled = false, allowOpenEnded = false, accent = 'teal', floating = false, onChange }: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange>({ from, to });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const startInput = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const floatingStyle = useFloatingFilter(open && floating && !disabled, trigger, panel, 420);
  const id = useId();
  const presets = dateRangePresets();
  const selected = presets.find(item => item.from === from && item.to === to);
  const tone = accents[accent];
  const valid = (allowOpenEnded || Boolean(draft.from && draft.to))
    && (!draft.from || !draft.to || draft.from <= draft.to);
  const displayFrom = from || (allowOpenEnded ? '不限' : '');
  const displayTo = to || (allowOpenEnded ? '不限' : '');

  useEffect(() => {
    if (!open) return;
    startInput.current?.focus({ preventScroll: true });
    const outside = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const commit = (value: DateRange) => {
    onChange(value.from, value.to);
    setOpen(false);
    trigger.current?.focus();
  };
  const cancel = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div ref={root} className={`relative flex min-w-0 basis-full flex-col gap-1 sm:flex-[1.3] ${floating ? '' : 'sm:min-w-64'}`}>
      <div className="flex items-center gap-1">
        {labelHelp}
        <span id={`${id}-label`} className="text-[11px] font-medium text-slate-600">{label}</span>
      </div>
      <button ref={trigger} type="button" disabled={disabled} aria-labelledby={`${id}-label`} aria-haspopup="dialog"
        aria-expanded={open && !disabled} aria-controls={open && !disabled ? `${id}-dialog` : undefined}
        title={`${displayFrom} 至 ${displayTo}`} onClick={() => { setDraft({ from, to }); setOpen(value => !value); }}
        className={`flex h-9 w-full items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 text-xs text-slate-700 outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-50 ${tone.trigger}`}>
        <CalendarDays className={`size-4 shrink-0 ${tone.icon}`} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-left tabular-nums">{displayFrom} <span className="px-0.5 text-slate-400">至</span> {displayTo}</span>
        {selected && <span className={`shrink-0 text-[10px] ${tone.selected}`}>{selected.label}</span>}
        <ChevronDown className={`size-3.5 shrink-0 text-slate-400 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && !disabled && (floating ? createPortal : (content: React.ReactNode) => content)(<div ref={panel} id={`${id}-dialog`} role="dialog" aria-label="选择日期范围"
        style={floating ? floatingStyle : undefined}
        className={`${floating ? 'z-[100]' : 'absolute left-0 top-full z-50 mt-1 w-full max-w-[calc(100vw-2rem)] sm:w-[420px]'} rounded-md border border-slate-200 bg-white shadow-lg`}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            if (valid) commit(draft);
          }
        }}>
        <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
          <span className="text-xs font-semibold text-slate-800">{label}</span>
          <button type="button" onClick={cancel} aria-label="关闭日期选择器" title="关闭日期选择器" className="flex size-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="size-3.5" /></button>
        </div>
        <div className="space-y-3 p-3">
          <div className="grid grid-cols-5 gap-1.5" aria-label="日期快捷筛选">
            {presets.map(item => <button key={item.label} type="button" onClick={() => commit(item)}
              aria-pressed={item.from === from && item.to === to}
              className={`h-8 rounded border px-1 text-[11px] transition-colors ${item.from === from && item.to === to ? tone.presetActive : tone.presetIdle}`}>
              {item.label}
            </button>)}
          </div>
          <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
            <label className="flex min-w-0 flex-col gap-1 text-[11px] text-slate-500">开始日期
              <input ref={startInput} type="date" value={draft.from} onChange={event => setDraft(value => ({ ...value, from: event.target.value }))}
                className={`h-9 min-w-0 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-700 outline-none focus:ring-2 ${tone.dateFocus}`} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-[11px] text-slate-500">结束日期
              <input type="date" value={draft.to} onChange={event => setDraft(value => ({ ...value, to: event.target.value }))}
                className={`h-9 min-w-0 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-700 outline-none focus:ring-2 ${tone.dateFocus}`} />
            </label>
          </div>
          {!valid && <p role="alert" className="text-[11px] text-red-700">{!draft.from || !draft.to ? '请选择完整的起止日期' : '开始日期不能晚于结束日期'}</p>}
          <MonthQuickPicker from={draft.from} to={draft.to} onChange={(nextFrom, nextTo) => setDraft({ from: nextFrom, to: nextTo })} accent={tone.month} defaultExpanded={false} />
        </div>
        <div className="flex items-center gap-2 border-t border-slate-100 px-3 py-2">
          {allowOpenEnded && <button type="button" onClick={() => commit({ from: '', to: '' })} className="mr-auto h-8 rounded-md px-2 text-xs text-slate-500 hover:bg-slate-50 hover:text-slate-700">清除日期</button>}
          <span className="flex-1" />
          <button type="button" onClick={cancel} className="h-8 rounded-md border border-slate-200 px-3 text-xs text-slate-600 hover:bg-slate-50">取消</button>
          <button type="button" disabled={!valid} onClick={() => commit(draft)} className={`h-8 rounded-md px-3 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50 ${tone.confirm}`}>确定</button>
        </div>
      </div>, document.body)}
    </div>
  );
}
