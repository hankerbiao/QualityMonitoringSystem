import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';
import { useFloatingFilter } from './useFloatingFilter';

export interface SearchableOption {
  value: string;
  label: string;
  detail?: string;
}

interface Props {
  label: string;
  options: SearchableOption[];
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  searchPlaceholder?: string;
  className?: string;
}

const ALL: SearchableOption = { value: '', label: '全部' };

function normalize(value: string) {
  return value.normalize('NFKC').trim().toLocaleLowerCase();
}

export function SearchableSelect({
  label, options, value, onChange, required = false, searchPlaceholder = '搜索' + label, className,
}: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const floatingStyle = useFloatingFilter(open, trigger, panel, 248);
  const available = required ? options : [ALL, ...options];
  const current = available.find((option) => option.value === value);
  const summary = current?.label ?? '请选择';
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const matches = available.filter((option) => {
    const text = normalize([option.label, option.detail].filter(Boolean).join(' '));
    return words.every((word) => text.includes(word));
  });
  const active = matches[activeIndex];
  const activeId = active ? id + '-option-' + activeIndex : undefined;

  useEffect(() => {
    if (!open) return;
    const focusFrame = window.requestAnimationFrame(() => searchInput.current?.focus());
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [open]);

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId, open]);

  const show = () => {
    setSearch('');
    setActiveIndex(Math.max(0, available.findIndex((option) => option.value === value)));
    setOpen(true);
  };

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const select = (option: SearchableOption) => {
    onChange(option.value);
    close();
  };

  const handleKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => Math.max(0, Math.min(index + delta, matches.length - 1)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active) select(active);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      close();
      const form = trigger.current?.form;
      if (!form) return;
      const controls = Array.from(form.querySelectorAll<HTMLElement>('button, input, select'))
        .filter((control) => !control.matches(':disabled') && control.tabIndex >= 0);
      const index = controls.findIndex((control) => control === trigger.current);
      controls[index + (event.shiftKey ? -1 : 1)]?.focus();
    }
  };

  const dismissOnBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget && !panel.current?.contains(event.relatedTarget)
      && !trigger.current?.contains(event.relatedTarget)) setOpen(false);
  };

  return (
    <div className={className}>
      <span id={id + '-label'}>{label}</span>
      <button ref={trigger} type="button" aria-labelledby={id + '-label ' + id + '-value'}
        aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id + '-list' : undefined}
        title={[summary, current?.detail].filter(Boolean).join(' ')}
        onClick={() => { if (open) close(); else show(); }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          show();
        }}
        className="flex h-9 w-full min-w-0 items-center justify-between gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 text-left text-sm text-slate-800 hover:border-slate-400 focus-visible:outline-2 focus-visible:outline-blue-600 aria-expanded:border-blue-500">
        <span id={id + '-value'} className="truncate">{summary}</span>
        <ChevronDown aria-hidden="true" className={'size-4 shrink-0 text-slate-500 ' + (open ? 'rotate-180' : '')} />
      </button>
      {open && createPortal(
        <div ref={panel} style={floatingStyle} onBlur={dismissOnBlur}
          className="z-[100] rounded-lg border border-slate-200 bg-white text-slate-900 shadow-lg">
          <div className="relative border-b border-slate-100 p-2">
            <Search aria-hidden="true" className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-slate-500" />
            <input ref={searchInput} type="search" role="combobox" aria-label={searchPlaceholder}
              aria-expanded="true" aria-autocomplete="list" aria-controls={id + '-list'}
              aria-activedescendant={activeId} placeholder={searchPlaceholder} value={search}
              onChange={(event) => { setSearch(event.target.value); setActiveIndex(0); }}
              onKeyDown={handleKeys}
              className="h-8 w-full rounded-md border border-slate-200 bg-slate-50 pl-8 pr-2 text-sm outline-none focus:border-blue-500" />
          </div>
          <div id={id + '-list'} role="listbox" aria-labelledby={id + '-label'} className="max-h-60 overflow-y-auto p-1">
            {matches.map((option, index) => (
              <div key={option.value} id={id + '-option-' + index} role="option"
                aria-selected={option.value === value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(option)}
                className={'flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm ' + (
                  index === activeIndex ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50'
                )}>
                <div className="min-w-0 flex-1 break-words">
                  {option.label}
                  {option.detail && <div className="mt-0.5 text-xs tabular-nums text-slate-600">{option.detail}</div>}
                </div>
                {option.value === value && <Check aria-hidden="true" className="size-4 shrink-0 text-blue-700" />}
              </div>
            ))}
            {!matches.length && (
              <p className="px-2.5 py-3 text-sm text-slate-500">{search ? '没有匹配项' : '暂无可选项'}</p>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
