import { useEffect, useRef, useState } from 'react';
import { Download, FileSearch, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { rtyApi } from '../../api/rtyApi';
import type { RTYCycleDetailQuery, RTYCycleDetails } from '../../types/rty';
import { REPAIR_DETAIL_COLUMNS } from './repairDetailColumns';

type CycleDetailTab = 'orders' | 'faults';

interface CycleDetailModalProps {
  title: string;
  query: RTYCycleDetailQuery;
  inputCount: number;
  defectCount: number;
  onClose: () => void;
}

const ORDER_COLUMNS = [
  ['VBELN', '销售订单'],
  ['AUFNR', '生产订单'],
  ['MAKTX_TH', '生产机型'],
  ['KID', '客户ID'],
  ['NAME1_ZU', '最终用户'],
  ['LGORT', '基地'],
  ['GSTRS', '计划开始时间'],
  ['GAMNG', '订单数量'],
  ['AUART', '订单类型'],
] as const;

function safeCell(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  return /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
}

export default function CycleDetailModal({
  title,
  query,
  inputCount,
  defectCount,
  onClose,
}: CycleDetailModalProps) {
  const [data, setData] = useState<RTYCycleDetails>({ orders: [], faults: [] });
  const [tab, setTab] = useState<CycleDetailTab>('orders');
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const requestId = useRef(0);
  const columns = tab === 'orders' ? ORDER_COLUMNS : REPAIR_DETAIL_COLUMNS;
  const rows = tab === 'orders' ? data.orders : data.faults;
  const rtyRate = inputCount ? ((inputCount - defectCount) / inputCount) * 100 : null;

  useEffect(() => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError('');
    void rtyApi.getCycleDetails(query).then((result) => {
      if (currentRequest === requestId.current) setData(result);
    }).catch((loadError: unknown) => {
      if (currentRequest === requestId.current) {
        setError(loadError instanceof Error ? loadError.message : '明细加载失败，请重试');
      }
    }).finally(() => {
      if (currentRequest === requestId.current) setLoading(false);
    });
    return () => { requestId.current += 1; };
  }, [query]);

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', closeOnEscape);
    closeButtonRef.current?.focus();
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  const exportRows = () => {
    if (exporting || loading || rows.length === 0) return;
    setExporting(true);
    try {
      const worksheet = XLSX.utils.aoa_to_sheet([
        columns.map(([, label]) => label),
        ...rows.map(row => columns.map(([key]) => safeCell(row[key]))),
      ]);
      worksheet['!autofilter'] = { ref: worksheet['!ref'] || 'A1' };
      worksheet['!cols'] = columns.map(([, label]) => ({
        wch: Math.min(36, Math.max(14, label.length * 1.5)),
      }));
      const workbook = XLSX.utils.book_new();
      const sheetName = tab === 'orders' ? '订单明细' : '维修明细';
      XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
      XLSX.writeFile(workbook, `${title}_${sheetName}_${query.dateFrom}_${query.dateTo}.xlsx`);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : '明细导出失败，请重试');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/45 p-3 sm:p-5"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="cycle-detail-title"
        className="flex max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-md border border-[var(--rty-border)] bg-[var(--rty-surface)] shadow-xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[var(--rty-border)] bg-[var(--rty-surface-header)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-start gap-2.5">
            <FileSearch className="mt-0.5 size-4 shrink-0 text-cyan-700" />
            <div className="min-w-0">
              <h2 id="cycle-detail-title" className="truncate text-sm font-bold text-[var(--rty-text-primary)]">{title}</h2>
              <p className="mt-1 text-xs font-medium tabular-nums text-[var(--rty-text-secondary)]">
                {query.dateFrom} 至 {query.dateTo}
                <span className="mx-2 text-[var(--rty-border)]">|</span>
                {query.orderScope === 'normal' ? '普通订单' : 'L6订单'}
                <span className="mx-2 text-[var(--rty-border)]">|</span>
                产量 {inputCount.toLocaleString('zh-CN')} · 故障 {defectCount.toLocaleString('zh-CN')} · RTY {rtyRate === null ? '-' : `${rtyRate.toFixed(2)}%`}
              </p>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-[var(--rty-text-secondary)] hover:bg-[var(--rty-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-600"
            title="关闭明细"
            aria-label="关闭明细"
          >
            <X className="size-4" />
          </button>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rty-border-subtle)] bg-[var(--rty-surface)] px-4 py-2 sm:px-5">
          <div role="tablist" aria-label="周期统计明细类型" className="inline-flex rounded-sm border border-[var(--rty-border)] bg-[var(--rty-surface-elevated)] p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'orders'}
              onClick={() => setTab('orders')}
              className={`rounded-sm px-3 py-1.5 text-xs font-semibold ${tab === 'orders' ? 'bg-slate-800 text-white' : 'text-[var(--rty-text-secondary)] hover:bg-[var(--rty-surface-header)]'}`}
            >
              订单 / 产量
              <span className="ml-1.5 tabular-nums">{data.orders.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'faults'}
              onClick={() => setTab('faults')}
              className={`rounded-sm px-3 py-1.5 text-xs font-semibold ${tab === 'faults' ? 'bg-slate-800 text-white' : 'text-[var(--rty-text-secondary)] hover:bg-[var(--rty-surface-header)]'}`}
            >
              维修记录
              <span className="ml-1.5 tabular-nums">{data.faults.length}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={exportRows}
            disabled={loading || exporting || rows.length === 0}
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-[var(--rty-border)] bg-[var(--rty-surface-elevated)] px-2.5 text-xs font-semibold text-[var(--rty-text-primary)] hover:bg-[var(--rty-surface-header)] disabled:cursor-not-allowed disabled:opacity-45"
            title={`导出${tab === 'orders' ? '订单 / 产量' : '维修记录'}明细`}
          >
            <Download className="size-3.5" />
            {exporting ? '导出中...' : `导出${tab === 'orders' ? '订单' : '维修记录'}`}
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-[var(--rty-surface)] p-3 sm:p-4">
          {error && <p role="alert" className="mb-3 text-xs text-red-700">{error}</p>}
          {loading ? (
            <div className="py-12 text-center text-sm font-medium text-[var(--rty-text-muted)]">正在加载明细...</div>
          ) : rows.length === 0 ? (
            <div className="py-12 text-center text-sm font-medium text-[var(--rty-text-muted)]">暂无明细数据</div>
          ) : (
            <table className={`w-full border border-[var(--rty-border)] text-left text-xs ${tab === 'orders' ? 'min-w-[900px]' : 'min-w-[1300px]'}`}>
              <thead className="sticky top-0 z-10 border-b border-[var(--rty-table-header-border)] bg-[var(--rty-table-header)] text-[var(--rty-table-header-text)]">
                <tr>{columns.map(([key, label]) => <th key={key} className="whitespace-nowrap px-3 py-2.5 font-semibold">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-[var(--rty-border-subtle)] text-[var(--rty-text-primary)]">
                {rows.map((row, index) => (
                  <tr key={`${String(row.AUFNR || '')}:${String(row.PCODE || '')}:${index}`} className={`${index % 2 === 0 ? 'bg-[var(--rty-row-even)]' : 'bg-[var(--rty-row-odd)]'} hover:bg-[var(--rty-row-hover)] transition-colors`}>
                    {columns.map(([key]) => (
                      <td key={key} className="max-w-64 px-3 py-2 font-medium tabular-nums" title={String(row[key] ?? '')}>
                        {row[key] === null || row[key] === undefined || row[key] === '' ? '-' : String(row[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <footer className="border-t border-[var(--rty-border)] bg-[var(--rty-surface-header)] px-4 py-2.5 text-xs font-medium tabular-nums text-[var(--rty-text-secondary)] sm:px-5">
          当前列表 {rows.length.toLocaleString('zh-CN')} 条
        </footer>
      </section>
    </div>
  );
}
