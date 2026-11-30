import { useEffect, useId, useRef, useState } from 'react';
import { Download, Search, X } from 'lucide-react';
import { mfrApi } from '../api/mfrApi';
import type { MFRExport, MFRFaultDetail, MFRFilters } from '../types/mfr';

export type MFRDetailSelection = { period: string };

const PAGE_SIZE = 50;

function faultsForPeriod(rows: MFRFaultDetail[], period: string) {
  return rows.filter(row => period.length === 7
    ? row.faultDate.slice(0, 7) === period
    : row.faultDate === period);
}

interface Props {
  filters: MFRFilters;
  selection: MFRDetailSelection;
  onClose: () => void;
  onExportFaults: (rows: MFRFaultDetail[], period: string, filters: MFRFilters) => void;
}

export default function MFRDetailDialog({ filters, selection, onClose, onExportFaults }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [result, setResult] = useState<MFRExport | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [exportError, setExportError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const { period } = selection;

  useEffect(() => {
    const modal = dialog.current;
    if (modal && !modal.open) modal.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    mfrApi.getExport(filters).then(data => {
      if (active) setResult(data);
    }).catch((err: unknown) => {
      if (active) setError(err instanceof Error ? err.message : '明细加载失败');
    });
    return () => { active = false; };
  }, [filters, retry]);

  const faultRows = result ? faultsForPeriod(result.faultDetails, period) : [];
  const term = keyword.trim().toLowerCase();
  const visibleFaults = faultRows.filter(row =>
    !term || [row.deviceSn, row.serviceOrder, row.changeId, row.partNumber, row.partName, row.customer]
      .some(value => value?.toLowerCase().includes(term)),
  );
  const deviceCount = new Set(visibleFaults.map(row => row.deviceSn).filter(Boolean)).size;
  const total = visibleFaults.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageEnd = pageStart + PAGE_SIZE;
  const loading = !result && !error;

  const exportRows = () => {
    if (!result || !visibleFaults.length) return;
    setExportError('');
    try {
      onExportFaults(visibleFaults, period, result.filters);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : '明细导出失败');
    }
  };

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby={titleId}
      className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-6xl overflow-auto rounded-md border border-slate-200 bg-white p-0 text-slate-800 shadow-xl backdrop:bg-slate-900/40">
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-slate-950">{period} 换下记录明细</h2>
          <p className="mt-1 text-xs text-slate-600">统计区间 {filters.dateFrom} 至 {filters.dateTo}</p>
        </div>
        <button type="button" aria-label="关闭明细" onClick={() => dialog.current?.close()}
          className="rounded-md p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-indigo-600">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      {loading && <p role="status" className="px-4 py-10 text-center text-sm text-slate-600">正在加载明细…</p>}
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-5 text-sm text-red-700">
        <p>{error}</p>
        <button type="button" className="underline" onClick={() => { setError(''); setRetry(value => value + 1); }}>重试</button>
      </div>}
      {result && <>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
          <label className="flex min-w-0 flex-1 basis-56 items-center gap-2 rounded-md border border-slate-300 px-2.5 focus-within:border-indigo-600">
            <Search className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
            <input type="search" aria-label="搜索故障明细" placeholder="搜索机器 SN、服务单号、记录 ID 或部件"
              value={keyword} onChange={event => { setKeyword(event.target.value); setPage(1); setExportError(''); }}
              className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
          <button type="button" onClick={exportRows} disabled={!visibleFaults.length}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-indigo-700 px-3 text-sm text-white hover:bg-indigo-800 focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:opacity-50">
            <Download className="size-4" aria-hidden="true" />导出筛选结果
          </button>
        </div>
        {exportError && <p role="alert" className="px-4 pt-2 text-sm text-red-700">{exportError}</p>}
        <p role="status" className="px-4 py-2 text-xs font-medium text-slate-700">
          {total} 次故障 · {deviceCount} 台整机
        </p>
        {total ? <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="明细表格">
          <table className="w-full min-w-[1000px] text-left text-xs">
            <thead className="bg-slate-50 text-slate-600"><tr>
              {['换件日期', '机器 SN（part_sn）', '服务单号', '换件记录 ID', '换件类型', '换件时间', '物料编码', '部件名称', '客户'].map(label => <th key={label} scope="col" className="px-4 py-2">{label}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {visibleFaults.slice(pageStart, pageEnd).map((row, index) => <tr key={`${row.changeId}-${pageStart + index}`}>
                {[row.faultDate, row.deviceSn, row.serviceOrder, row.changeId, row.changeType, row.occurredAt, row.partNumber, row.partName, row.customer]
                  .map((value, column) => <td key={column} className="px-4 py-2">{value || '—'}</td>)}
              </tr>)}
            </tbody>
          </table>
        </div> : <p className="px-4 py-10 text-center text-sm text-slate-600">
          {keyword ? '没有符合搜索条件的记录' : '暂无换下记录'}
        </p>}
        {totalPages > 1 && <nav aria-label="明细分页" className="flex items-center justify-end gap-3 border-t border-slate-200 px-4 py-2 text-xs">
          <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)} className="rounded border border-slate-300 px-2.5 py-1.5 disabled:opacity-40">上一页</button>
          <span>{page} / {totalPages}</span>
          <button type="button" disabled={page === totalPages} onClick={() => setPage(page + 1)} className="rounded border border-slate-300 px-2.5 py-1.5 disabled:opacity-40">下一页</button>
        </nav>}
      </>}
    </dialog>
  );
}
