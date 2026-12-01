import type { ReportStats, StatusOption } from '../../api/humitureReportApi';

const statusColors: Record<number, string> = {
  1: '#15803d',
  2: '#dc2626',
  3: '#64748b',
  4: '#94a3b8',
  5: '#d97706',
};
const number = new Intl.NumberFormat('zh-CN');
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
const sectionClass = 'min-w-0 rounded-xl border border-slate-200 bg-white px-4 py-3.5';

export function HumitureReportStats({ data, statuses, activeStatus, loading, error, onSelect, onRetry }: {
  data?: ReportStats;
  statuses: Map<number, StatusOption>;
  activeStatus: string;
  loading: boolean;
  error: string;
  onSelect: (status: string) => void;
  onRetry: () => void;
}) {
  const abnormal = data?.statusCounts.find((row) => row.status === 2)?.count ?? 0;
  const peak = Math.max(0, ...(data?.abnormalTrend.map((row) => row.count) ?? []));
  const entries = data?.statusCounts.map((item) => ({
    ...item,
    label: item.status == null ? '其他' : statuses.get(item.status)?.name ?? '状态 ' + item.status,
    color: statusColors[item.status ?? 0] ?? '#475569',
    canFilter: item.status != null && statuses.has(item.status),
  })) ?? [];

  return (
    <section aria-label="报表统计" aria-busy={loading} className="grid gap-3 md:grid-cols-2">
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 md:col-span-2">
          <span>{data ? '统计刷新失败，仍显示上次结果。' : '统计加载失败。'}{error}</span>
          <button type="button" className="font-medium underline" onClick={onRetry}>重试统计</button>
        </div>
      )}
      <div className={sectionClass}>
        <h2 className="text-sm font-semibold">状态分布</h2>
        <dl className="mt-3 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <div className="flex items-baseline gap-2">
            <dt className="text-xs text-slate-600">记录总数</dt>
            <dd className="text-xl font-semibold tabular-nums">{data ? number.format(data.total) : '—'}</dd>
          </div>
          <div className="flex items-baseline gap-2">
            <dt className="text-xs text-slate-600">异常率</dt>
            <dd className="text-xl font-semibold tabular-nums text-red-700">{data?.total ? percent.format(abnormal / data.total) : '—'}</dd>
          </div>
        </dl>
        {data && data.total > 0 ? (
          <>
            <div aria-hidden="true" className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-slate-100">
              {entries.filter((item) => item.count > 0).map((item) => (
                <div key={item.label} style={{ flexGrow: item.count, backgroundColor: item.color }} />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {entries.map((item) => {
                const content = <><span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: item.color }} />{item.label} <strong className="tabular-nums">{number.format(item.count)}</strong></>;
                const className = 'inline-flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-1 text-xs text-slate-700';
                return (
                  <li key={item.label}>
                    {item.canFilter ? (
                      <button type="button" aria-pressed={activeStatus === String(item.status)} title={'筛选' + item.label + '明细'}
                        onClick={() => onSelect(String(item.status))}
                        className={className + ' hover:bg-slate-100 aria-pressed:border-blue-200 aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}>
                        {content}
                      </button>
                    ) : <span className={className}>{content}</span>}
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-500">{data ? '当前范围内没有记录' : loading ? '正在统计…' : '暂无统计'}</p>
        )}
      </div>
      <div className={sectionClass}>
        <h2 className="text-sm font-semibold">异常趋势 <span className="ml-1 text-xs font-normal text-slate-500">条</span></h2>
        {data && peak > 0 ? (
          <ol className="mt-3 flex items-end gap-1.5" aria-label="各时段异常记录数">
            {data.abnormalTrend.map((bucket) => (
              <li key={bucket.start} title={bucket.start + ' 至 ' + bucket.end + '，' + number.format(bucket.count) + ' 条'}
                aria-label={bucket.start + ' 至 ' + bucket.end + '，' + number.format(bucket.count) + ' 条'}
                className="flex min-w-0 flex-1 flex-col items-center">
                <div className="flex h-20 w-full flex-col items-center justify-end gap-1 border-b border-slate-200">
                  <span className="text-xs font-semibold tabular-nums text-slate-700">{number.format(bucket.count)}</span>
                  <span aria-hidden="true" className="w-3/4 max-w-14 rounded-t bg-red-600" style={{ height: Math.round(58 * bucket.count / peak) }} />
                </div>
                <time dateTime={bucket.start.replace(' ', 'T') + '+08:00'} className="mt-1.5 text-center text-[10px] leading-tight tabular-nums text-slate-600 sm:text-xs">
                  <span className="block">{bucket.start.slice(5, 10)}</span>
                  <span className="block">{bucket.start.slice(11, 16)}</span>
                </time>
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-3 text-sm text-slate-500">
            {data ? (abnormal ? '暂时无法获取异常趋势' : '当前范围内没有异常记录') : loading ? '正在统计…' : '暂无统计'}
          </p>
        )}
      </div>
    </section>
  );
}
