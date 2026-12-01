import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChartNoAxesCombined, ChevronLeft, ChevronRight, Download, Loader2, Thermometer, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import {
  humitureReportApi,
  type FilterOptions,
  type HumitureRow,
  type ReportCriteria,
  type ReportFilters,
  type ReportOption,
  type ReportPage,
  type ReportStats,
} from '../api/humitureReportApi';
import { HumitureReportStats } from '../components/humiture/HumitureReportStats';
import { SearchableSelect } from '../components/shared/SearchableSelect';
import {
  DEFAULT_HUMITURE_RANGE,
  HumitureTimeRangePicker,
  resolveHumitureRange,
  type HumitureTimeRange,
} from '../components/humiture/HumitureTimeRangePicker';

const EMPTY_FILTERS: ReportFilters = {
  coreCompanyId: '', coreFactoryId: '', coreLineId: '', coreDeviceId: '',
  uuid: '', status: '',
};
const title = '工厂温湿度实时看板(测试)';

const exportColumns = [
  ['coreLineName', '所属产线'],
  ['name', '名称'],
  ['uuid', '序列号'],
  ['temperature', '温度 (°C)'],
  ['temperatureLower', '温度下限 (°C)'],
  ['temperatureUpper', '温度上限 (°C)'],
  ['humidity', '湿度 (%RH)'],
  ['humidityLower', '湿度下限 (%RH)'],
  ['humidityUpper', '湿度上限 (%RH)'],
  ['status', '状态'],
  ['statusTime', '时长 (秒)'],
  ['createTime', '创建时间'],
] as const satisfies readonly (readonly [keyof HumitureRow, string])[];

const detailColumns = [
  '序号', '所属产线', '名称', '序列号', '温度 (°C)', '湿度 (%RH)', '状态', '时长 (秒)', '创建时间',
];
const statusStyle: Record<number, string> = {
  1: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  2: 'bg-rose-50 text-rose-800 ring-rose-200',
  5: 'bg-amber-50 text-amber-900 ring-amber-200',
};
const controlClass = 'h-9 min-w-0 rounded-md border border-slate-300 bg-white px-2 text-sm outline-none focus-visible:border-blue-600 focus-visible:ring-1 focus-visible:ring-blue-600';
const filterFieldClass = 'flex min-w-0 grow basis-28 flex-col gap-1 text-xs text-slate-600 sm:w-28 sm:grow-0 sm:basis-auto 2xl:w-36';
const pageButtonClass = 'inline-flex h-8 min-w-8 items-center justify-center rounded-md px-1.5 hover:bg-slate-100 focus-visible:outline-blue-600 disabled:opacity-40';
const cellClass = 'px-3 py-1.5';

function Reading({ value, lower, upper }: {
  value: number | null;
  lower: number | null;
  upper: number | null;
}) {
  const limits = lower == null
    ? (upper == null ? '' : '≤ ' + upper)
    : (upper == null ? '≥ ' + lower : lower + ' – ' + upper);
  const outside = value != null && ((lower != null && value < lower) || (upper != null && value > upper));

  return (
    <>
      <div className={'font-semibold tabular-nums ' + (outside ? 'text-rose-800' : 'text-slate-900')}>
        {value ?? '—'}
        {outside && <span className="sr-only">，超出阈值</span>}
      </div>
      {limits && <div className="text-xs tabular-nums text-slate-500"><span className="sr-only">阈值 </span>{limits}</div>}
    </>
  );
}

function defaultFilters(options: FilterOptions): ReportFilters {
  return {
    ...EMPTY_FILTERS,
    coreCompanyId: options.baseRestricted && options.companies[0] ? String(options.companies[0].id) : '',
  };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function FilterSelect({ label, value, options, onChange, required, searchPlaceholder }: {
  label: string;
  value: string;
  options: (ReportOption & { uuid?: string })[];
  onChange: (value: string) => void;
  required?: boolean;
  searchPlaceholder?: string;
}) {
  return (
    <SearchableSelect
      label={label}
      value={value}
      options={options.map((option) => ({ value: String(option.id), label: option.name, detail: option.uuid }))}
      onChange={onChange}
      required={required}
      searchPlaceholder={searchPlaceholder}
      className={filterFieldClass}
    />
  );
}

interface ReportRequest {
  criteria: ReportCriteria;
  status: string;
  current: number;
  pageSize: number;
}

function reportRequest(filters: ReportFilters, range: HumitureTimeRange, pageSize: number): ReportRequest {
  const { status, ...equipment } = filters;
  return {
    criteria: { ...equipment, uuid: equipment.uuid.trim(), ...resolveHumitureRange(range) },
    status,
    current: 1,
    pageSize,
  };
}

export default function HumitureReportPage() {
  const navigate = useNavigate();
  const [options, setOptions] = useState<FilterOptions>();
  const [optionsError, setOptionsError] = useState('');
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [range, setRange] = useState<HumitureTimeRange>(DEFAULT_HUMITURE_RANGE);
  const [request, setRequest] = useState<ReportRequest>();
  const [result, setResult] = useState<ReportPage>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [stats, setStats] = useState<ReportStats>();
  const statsDialog = useRef<HTMLDialogElement>(null);
  const detailsHeading = useRef<HTMLHeadingElement>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsError, setStatsError] = useState('');
  const [statsAttempt, setStatsAttempt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    humitureReportApi.getOptions(controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setOptions(data);
      if (data.baseRestricted && !data.companies.length) return;
      const initialFilters = defaultFilters(data);
      setFilters(initialFilters);
      setLoading(true);
      setRequest(reportRequest(initialFilters, DEFAULT_HUMITURE_RANGE, 10));
    }).catch((err) => {
      if (!controller.signal.aborted) setOptionsError(errorMessage(err, '筛选项加载失败'));
    });
    return () => controller.abort();
  }, [optionsAttempt]);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const { criteria, ...pagination } = request;
    humitureReportApi.getReport({ ...criteria, ...pagination }, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult(data);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(errorMessage(err, '温湿度报表查询失败'));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [request]);

  const criteria = statsOpen ? request?.criteria : undefined;
  useEffect(() => {
    if (!criteria) return;
    const controller = new AbortController();
    setStatsLoading(true);
    setStatsError('');
    humitureReportApi.getStats(criteria, controller.signal).then((data) => {
      if (!controller.signal.aborted) setStats(data);
    }).catch((err) => {
      if (!controller.signal.aborted) setStatsError(errorMessage(err, '暂时无法统计，请重试'));
    }).finally(() => {
      if (!controller.signal.aborted) setStatsLoading(false);
    });
    return () => controller.abort();
  }, [criteria, statsAttempt]);

  const rows = result?.rows ?? [];
  const current = request?.current ?? 1;
  const pageSize = request?.pageSize ?? 10;
  const startRow = (current - 1) * pageSize + 1;
  const pageCount = Math.max(1, Math.ceil((result?.total ?? 0) / pageSize));
  const pages = [...new Set([1, current - 2, current - 1, current, current + 1, current + 2, pageCount])]
    .filter((page) => page >= 1 && page <= pageCount).sort((a, b) => a - b);
  const statuses = new Map(options?.statuses.map((status) => [status.id, status]));
  const noBaseAccess = Boolean(options?.baseRestricted && !options.companies.length);
  const factories = options?.factories.filter((item) =>
    !filters.coreCompanyId || item.parentId === Number(filters.coreCompanyId)) ?? [];
  const lines = options?.lines.filter((item) => filters.coreFactoryId
    ? item.parentId === Number(filters.coreFactoryId)
    : factories.some((factory) => factory.id === item.parentId)) ?? [];
  const devices = options?.devices.filter((item) => filters.coreLineId
    ? item.parentId === Number(filters.coreLineId)
    : lines.some((line) => line.id === item.parentId)) ?? [];

  const query = (next: ReportRequest) => {
    setResult(undefined);
    setSelected(new Set());
    setError('');
    setExportError('');
    setLoading(true);
    if (next.criteria !== request?.criteria) {
      setStats(undefined);
      setStatsError('');
      setStatsLoading(statsOpen);
    }
    setRequest(next);
  };

  const runSearch = (event: FormEvent) => {
    event.preventDefault();
    query(reportRequest(filters, range, pageSize));
  };

  const changeRange = (next: HumitureTimeRange) => {
    setRange(next);
    query(reportRequest(filters, next, pageSize));
  };

  const clearFilters = () => {
    if (!options) return;
    const next = defaultFilters(options);
    setFilters(next);
    setRange(DEFAULT_HUMITURE_RANGE);
    query(reportRequest(next, DEFAULT_HUMITURE_RANGE, pageSize));
  };

  const filterByStatus = (value: string) => {
    if (!request) return;
    const status = request.status === value ? '' : value;
    setFilters((draft) => ({ ...draft, status }));
    query({ ...request, status, current: 1 });
    statsDialog.current?.close();
    detailsHeading.current?.focus();
  };

  const changePage = (page: number, size = pageSize) => {
    if (request) query({ ...request, current: page, pageSize: size });
  };

  const toggleRow = (id: string) => setSelected((selection) => {
    const next = new Set(selection);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const exportRows = async () => {
    setExporting(true);
    setExportError('');
    try {
      const XLSX = await import('xlsx');
      const records = rows.flatMap((row, index) => {
        if (selected.size && !selected.has(row.id)) return [];
        return [[startRow + index, ...exportColumns.map(([key]) => (
          key === 'status' && row.status != null ? statuses.get(row.status)?.name ?? row.status : row[key]
        ))]];
      });
      const sheet = XLSX.utils.aoa_to_sheet([['序号', ...exportColumns.map(([, label]) => label)], ...records]);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, '温湿度明细');
      XLSX.writeFile(workbook, title + '.xlsx');
    } catch {
      setExportError('报表导出失败，请重试');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900 lg:h-dvh lg:overflow-hidden">
      <header className="shrink-0 border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1680px] items-start gap-2 px-3 py-2 sm:items-center sm:gap-3 sm:px-5">
          <button type="button" aria-label="返回首页" onClick={() => navigate('/')} className="rounded-md p-2 text-slate-600 hover:bg-slate-100">
            <ArrowLeft className="size-4" />
          </button>
          <div aria-hidden="true" className="hidden size-8 place-items-center rounded-md bg-blue-50 text-blue-700 sm:grid">
            <Thermometer className="size-4" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-semibold tracking-tight sm:text-xl">{title}</h1>
            <p className="mt-1 text-xs leading-5 text-slate-600 sm:text-sm">
              点击查询获取最新设备记录。
            </p>
          </div>
          <button type="button" aria-haspopup="dialog" disabled={!request}
            onClick={() => {
              statsDialog.current?.showModal();
              setStatsOpen(true);
            }}
            className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-blue-200 bg-white px-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 sm:px-3">
            <ChartNoAxesCombined aria-hidden="true" className="size-4" />
            统计分析
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1680px] flex-1 flex-col gap-3 px-3 py-3 sm:px-5 lg:min-h-0">
        <form onSubmit={runSearch} className="shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-2.5">
          <fieldset disabled={!options || noBaseAccess} className="flex flex-wrap items-end gap-x-2.5 gap-y-2 disabled:opacity-60">
            <div className="w-full min-w-0 space-y-1 sm:w-60">
              <p className="text-xs text-slate-600">时间范围</p>
              <HumitureTimeRangePicker value={range} onChange={changeRange} />
            </div>
            <FilterSelect label="所属企业" value={filters.coreCompanyId} options={options?.companies ?? []} required={options?.baseRestricted}
              onChange={(value) => setFilters({ ...filters, coreCompanyId: value, coreFactoryId: '', coreLineId: '', coreDeviceId: '' })} />
            <FilterSelect label="所属厂区" value={filters.coreFactoryId} options={factories}
              onChange={(value) => setFilters({ ...filters, coreFactoryId: value, coreLineId: '', coreDeviceId: '' })} />
            <FilterSelect label="所属产线" value={filters.coreLineId} options={lines}
              onChange={(value) => setFilters({ ...filters, coreLineId: value, coreDeviceId: '' })} />
            <FilterSelect label="设备" value={filters.coreDeviceId} options={devices} searchPlaceholder="搜索设备名称或序列号"
              onChange={(value) => setFilters({ ...filters, coreDeviceId: value })} />
            <label className={filterFieldClass}>
              序列号
              <input className={controlClass} placeholder="完整序列号" maxLength={100} value={filters.uuid} onChange={(e) => setFilters({ ...filters, uuid: e.target.value })} />
            </label>
            <FilterSelect label="设备状态" value={filters.status} options={options?.statuses ?? []}
              onChange={(value) => setFilters({ ...filters, status: value })} />
            <div className="flex shrink-0 items-center gap-2 xl:ml-auto">
              <button type="submit" className="h-9 rounded-md bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800">查询</button>
              <button type="button" onClick={clearFilters}
                className="h-9 rounded-md border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-100">
                清除筛选
              </button>
            </div>
          </fieldset>
        </form>

        {optionsError && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            <span>筛选项加载失败：{optionsError}</span>
            <button type="button" className="underline" onClick={() => { setOptionsError(''); setOptionsAttempt((value) => value + 1); }}>重试</button>
          </div>
        )}
        {(exportError || error) && (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {exportError || error}
          </p>
        )}

        <section aria-label="温湿度设备记录" aria-busy={loading} className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 sm:px-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 ref={detailsHeading} tabIndex={-1} className="text-sm font-semibold">设备明细</h2>
              {result && <span className="text-xs tabular-nums text-slate-600">共 {result.total.toLocaleString('zh-CN')} 条</span>}
              {request?.status && (
                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs font-medium text-blue-800">{statuses.get(Number(request.status))?.name}</span>
              )}
            </div>
            <button type="button" onClick={() => void exportRows()} disabled={loading || exporting || !rows.length}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-blue-200 px-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50">
              <Download aria-hidden="true" className="size-4" />
              {selected.size ? '导出所选' : '导出本页'}
            </button>
          </div>
          <div role="region" aria-label="设备记录表格" tabIndex={0}
            className="relative max-h-[70dvh] min-h-0 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 lg:max-h-none">
            <table className="w-full min-w-[940px] whitespace-nowrap text-left text-sm">
              <thead className="sticky top-0 z-10 bg-slate-100 text-xs text-slate-700">
                <tr>
                  <th scope="col" className="w-9 px-3 py-2">
                    <input type="checkbox" aria-label="选择本页所有记录" className="accent-blue-700" disabled={loading || !rows.length}
                      checked={Boolean(rows.length && rows.length === selected.size)}
                      ref={(element) => { if (element) element.indeterminate = selected.size > 0 && selected.size < rows.length; }}
                      onChange={(e) => setSelected(new Set(e.target.checked ? rows.map((row) => row.id) : []))} />
                  </th>
                  {detailColumns.map((label) => <th scope="col" key={label} className="px-3 py-2 font-semibold">{label}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {rows.map((row, index) => {
                  const status = row.status == null ? undefined : statuses.get(row.status);
                  const badgeClass = (row.status != null && statusStyle[row.status]) || 'bg-slate-100 text-slate-700 ring-slate-200';
                  const lineParts = row.coreLineName.split('/');
                  const line = lineParts.pop();
                  const site = lineParts.join(' / ');
                  const [day, time] = row.createTime.replace('T', ' ').split(' ', 2);
                  return (
                    <tr key={row.id} className={selected.has(row.id) ? 'bg-blue-50' : 'hover:bg-slate-50'}>
                      <td className={cellClass}>
                        <input type="checkbox" aria-label={'选择第 ' + (startRow + index) + ' 条记录'}
                          checked={selected.has(row.id)} disabled={loading} onChange={() => toggleRow(row.id)} className="accent-blue-700" />
                      </td>
                      <td className={cellClass + ' tabular-nums text-slate-500'}>{startRow + index}</td>
                      <td className={cellClass}>
                        <div>{line || '—'}</div>
                        {site && <div className="text-xs text-slate-500">{site}</div>}
                      </td>
                      <td className={cellClass + ' font-medium text-slate-900'}>{row.name || '—'}</td>
                      <td className={cellClass + ' tabular-nums text-slate-600'}>{row.uuid || '—'}</td>
                      <td className={cellClass}><Reading value={row.temperature} lower={row.temperatureLower} upper={row.temperatureUpper} /></td>
                      <td className={cellClass}><Reading value={row.humidity} lower={row.humidityLower} upper={row.humidityUpper} /></td>
                      <td className={cellClass}>
                        {row.status == null ? '—' : (
                          <span className={'inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ' + badgeClass}>
                            {status?.name ?? row.status}
                          </span>
                        )}
                      </td>
                      <td className={cellClass + ' tabular-nums'}>{row.statusTime ?? '—'}</td>
                      <td className={cellClass + ' tabular-nums'}>
                        <div>{day || '—'}</div>
                        {time && <div className="text-xs text-slate-500">{time}</div>}
                      </td>
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr><td colSpan={detailColumns.length + 1} className="h-40 text-center text-slate-500">
                    {loading || (!options && !optionsError)
                      ? <><Loader2 className="mr-2 inline size-4 animate-spin" />加载中</>
                      : noBaseAccess ? '当前账号没有可查询的基地'
                      : error || optionsError ? '暂时无法获取记录' : '没有查询到记录'}
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-600">
            {rows.length > 0 && (
              <span className="text-xs tabular-nums">第 {startRow.toLocaleString('zh-CN')}–{(startRow + rows.length - 1).toLocaleString('zh-CN')} 条</span>
            )}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <nav aria-label="报表分页" className="flex flex-wrap items-center gap-1">
                <button type="button" aria-label="上一页" className={pageButtonClass} disabled={loading || current <= 1}
                  onClick={() => changePage(current - 1)}><ChevronLeft className="size-4" /></button>
                {pages.map((page, index) => (
                  <span key={page} className="flex items-center gap-1">
                    {index > 0 && page - pages[index - 1] > 1 && <span aria-hidden="true" className="px-1">…</span>}
                    <button type="button" aria-label={'第 ' + page + ' 页'} aria-current={page === current ? 'page' : undefined}
                      disabled={loading || page === current} onClick={() => changePage(page)}
                      className={pageButtonClass + (page === current ? ' border border-blue-300 text-blue-700 disabled:opacity-100' : '')}>{page}</button>
                  </span>
                ))}
                <button type="button" aria-label="下一页" className={pageButtonClass} disabled={loading || current >= pageCount}
                  onClick={() => changePage(current + 1)}><ChevronRight className="size-4" /></button>
              </nav>
              <select aria-label="每页条数" value={pageSize} disabled={loading || !request}
                onChange={(e) => changePage(1, Number(e.target.value))} className={controlClass}>
                {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size} 条/页</option>)}
              </select>
            </div>
          </footer>
        </section>
      </main>
      <dialog ref={statsDialog} aria-labelledby="humiture-stats-title"
        onClose={() => setStatsOpen(false)}
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
        className="fixed inset-0 z-50 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-5xl overflow-y-auto rounded-xl border border-slate-200 bg-white text-slate-900 shadow-xl backdrop:bg-slate-900/40">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div>
            <h2 id="humiture-stats-title" className="text-base font-semibold">统计分析</h2>
            <p className="mt-1 text-xs leading-5 text-slate-600">统计覆盖已查询的时间和设备范围。点击状态可返回对应明细。</p>
          </div>
          <button type="button" aria-label="关闭统计分析" onClick={() => statsDialog.current?.close()}
            className="shrink-0 rounded-md p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600">
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {statsOpen && request && (
          <div className="bg-slate-50 p-3 sm:p-4">
            <HumitureReportStats data={stats} statuses={statuses} activeStatus={request.status}
              loading={statsLoading} error={statsError} onSelect={filterByStatus}
              onRetry={() => setStatsAttempt((attempt) => attempt + 1)} />
          </div>
        )}
      </dialog>
    </div>
  );
}
