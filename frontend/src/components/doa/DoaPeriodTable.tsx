import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarRange, Download, Filter } from "lucide-react";
import { doaApi } from "../../api/doaApi";
import type { DoaFilters, DoaTrendItem } from "../../types/doa";
import { HelpTooltip } from "../shared/HelpTooltip";
import { SortIcon } from "../shared/SortIcon";

type SortField =
  | "period"
  | "repairServerCount"
  | "repairRate"
  | "replacementCount"
  | "replacementRate"
  | "shippedCount";

type SortDirection = "asc" | "desc";

interface DoaPeriodTableProps {
  trend: DoaTrendItem[];
  filters: DoaFilters;
  loading: boolean;
  canExportAudit?: boolean;
  exporting: boolean;
  onExportAudit: () => void;
}

function num(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value);
}

function rate(value: number | null) {
  return value == null ? "—" : `${value.toFixed(2)}%`;
}

function filtersForPeriod(filters: DoaFilters, period: string): DoaFilters {
  if (filters.timeGranularity === "day") {
    return { ...filters, acceptedDateFrom: period, acceptedDateTo: period };
  }
  if (filters.timeGranularity === "year") {
    return {
      ...filters,
      acceptedDateFrom: `${period}-01-01`,
      acceptedDateTo: `${period}-12-31`,
    };
  }
  const [year, month] = period.split("-").map(Number);
  if (!year || !month) return filters;
  const lastDay = String(new Date(year, month, 0).getDate()).padStart(2, "0");
  return {
    ...filters,
    acceptedDateFrom: `${period}-01`,
    acceptedDateTo: `${period}-${lastDay}`,
  };
}

function hasRepairActivity(item: DoaTrendItem) {
  return (
    item.repairCount > 0 ||
    item.repairServerCount > 0 ||
    item.replacementCount > 0
  );
}

const COLUMNS: Array<{
  field: SortField;
  label: string;
  align: "left" | "right";
}> = [
  { field: "period", label: "时间", align: "left" },
  { field: "repairServerCount", label: "报修服务器数", align: "right" },
  { field: "repairRate", label: "报修率", align: "right" },
  { field: "replacementCount", label: "换件不良数量", align: "right" },
  { field: "replacementRate", label: "换件率", align: "right" },
  { field: "shippedCount", label: "当期出货量", align: "right" },
];

export function DoaPeriodTable({
  trend,
  filters,
  loading,
  canExportAudit,
  exporting,
  onExportAudit,
}: DoaPeriodTableProps) {
  const [onlyWithRepairs, setOnlyWithRepairs] = useState(false);
  const [sortField, setSortField] = useState<SortField>("period");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");

  const activeRepairCount = useMemo(
    () => trend.filter(hasRepairActivity).length,
    [trend],
  );

  const visibleRows = useMemo(() => {
    const base = onlyWithRepairs ? trend.filter(hasRepairActivity) : trend;
    const factor = sortDirection === "asc" ? 1 : -1;
    return [...base].sort((a, b) => {
      if (sortField === "period") {
        return a.period.localeCompare(b.period) * factor;
      }
      const av = a[sortField];
      const bv = b[sortField];
      if (av == null && bv == null) return a.period.localeCompare(b.period);
      if (av == null) return 1;
      if (bv == null) return -1;
      if (av !== bv) return (av - bv) * factor;
      return a.period.localeCompare(b.period);
    });
  }, [trend, onlyWithRepairs, sortField, sortDirection]);

  const totals = useMemo(() => {
    const repairServerCount = visibleRows.reduce(
      (sum, item) => sum + item.repairServerCount,
      0,
    );
    const repairCount = visibleRows.reduce(
      (sum, item) => sum + item.repairCount,
      0,
    );
    const replacementCount = visibleRows.reduce(
      (sum, item) => sum + item.replacementCount,
      0,
    );
    const shippedCount = visibleRows.reduce(
      (sum, item) => sum + item.shippedCount,
      0,
    );
    return {
      repairServerCount,
      replacementCount,
      shippedCount,
      repairRate: shippedCount > 0 ? (repairCount / shippedCount) * 100 : null,
      replacementRate:
        shippedCount > 0 ? (replacementCount / shippedCount) * 100 : null,
    };
  }, [visibleRows]);

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setSortField(field);
    setSortDirection(field === "period" ? "desc" : "desc");
  };

  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4">
        <div className="flex items-center gap-1.5">
          <CalendarRange
            className="size-4 shrink-0 text-emerald-700"
            aria-hidden="true"
          />
          <h2 className="text-sm font-semibold text-slate-900">周期明细</h2>
          <HelpTooltip label="查看周期明细说明">
            <p>报修按申报单号日期，出货按实际发货日期，分别按日、月或年汇总。</p>
            <p className="mt-1">
              报修服务器数为当期有效报修的非空序列号去重数；报修率和换件率分别以问题批次数量、有效换件报修的问题批次数量为分子，除以当期出货数量，再乘以
              100%。
            </p>
            <p className="mt-1">
              有效报修需判定结果为“是”、非待受理且问题批次数量非空。申报日期异常不计入；机型直接使用
              SCS 主机型号字段，未返回或冲突的单独归类。
            </p>
          </HelpTooltip>
          {!loading && (
            <span className="font-mono text-xs tabular-nums text-slate-500">
              {onlyWithRepairs
                ? `${num(visibleRows.length)} / ${num(trend.length)} 个周期`
                : `${num(trend.length)} 个周期`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!loading && trend.length > 0 && (
            <button
              type="button"
              aria-pressed={onlyWithRepairs}
              disabled={activeRepairCount === 0 && !onlyWithRepairs}
              onClick={() => setOnlyWithRepairs((value) => !value)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                onlyWithRepairs
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              }`}
            >
              <Filter className="size-3.5" aria-hidden="true" />
              仅看有报修
              <span className="font-mono tabular-nums opacity-75">
                ({num(activeRepairCount)})
              </span>
            </button>
          )}
          {canExportAudit && (
            <button
              type="button"
              onClick={onExportAudit}
              disabled={exporting || loading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="size-3.5" aria-hidden="true" />
              {exporting ? "导出中…" : "导出核对数据"}
            </button>
          )}
        </div>
      </div>

      <div className="max-h-[360px] overflow-auto border-t border-slate-200">
        <table className="w-full min-w-[760px] border-collapse text-left text-sm">
          <thead>
            <tr className="bg-slate-50">
              {COLUMNS.map((col) => {
                const isSorted = sortField === col.field;
                const ariaSort = isSorted
                  ? sortDirection === "asc"
                    ? "ascending"
                    : "descending"
                  : "none";
                return (
                  <th
                    key={col.field}
                    aria-sort={ariaSort}
                    className={`sticky top-0 z-10 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 ${
                      col.align === "right" ? "text-right" : "text-left"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSort(col.field)}
                      className={`inline-flex items-center gap-1 transition-colors hover:text-slate-950 ${
                        isSorted ? "text-slate-950" : ""
                      }`}
                    >
                      <span>{col.label}</span>
                      <SortIcon
                        field={col.field}
                        activeField={sortField}
                        direction={sortDirection}
                      />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200">
            {!loading &&
              visibleRows.map((item) => {
                const isZero = !hasRepairActivity(item);
                return (
                  <tr
                    key={item.period}
                    className="transition-colors hover:bg-emerald-50/40"
                  >
                    <td className="px-4 py-2 font-mono text-xs font-medium text-slate-800 sm:text-sm">
                      {item.period}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {item.repairServerCount > 0 ? (
                        <Link
                          className="text-blue-700 underline-offset-2 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(filtersForPeriod(filters, item.period))}`}
                        >
                          {num(item.repairServerCount)}
                        </Link>
                      ) : (
                        <Link
                          className="text-slate-400 underline-offset-2 hover:text-blue-700 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(filtersForPeriod(filters, item.period))}`}
                        >
                          0
                        </Link>
                      )}
                    </td>
                    <td
                      className={`px-4 py-2 text-right font-mono tabular-nums ${
                        isZero
                          ? "text-slate-400"
                          : "font-semibold text-emerald-700"
                      }`}
                    >
                      {rate(item.repairRate)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      {item.replacementCount > 0 ? (
                        <Link
                          className="text-blue-700 underline-offset-2 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(filtersForPeriod(filters, item.period), { replacementOnly: "true" })}`}
                        >
                          {num(item.replacementCount)}
                        </Link>
                      ) : (
                        <Link
                          className="text-slate-400 underline-offset-2 hover:text-blue-700 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(filtersForPeriod(filters, item.period), { replacementOnly: "true" })}`}
                        >
                          0
                        </Link>
                      )}
                    </td>
                    <td
                      className={`px-4 py-2 text-right font-mono tabular-nums ${
                        item.replacementCount === 0
                          ? "text-slate-400"
                          : "font-semibold text-blue-700"
                      }`}
                    >
                      {rate(item.replacementRate)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">
                      <Link
                        className="text-blue-700 underline-offset-2 hover:underline"
                        to={`/doa/orders?${doaApi.buildQuery(filtersForPeriod(filters, item.period))}`}
                      >
                        {num(item.shippedCount)}
                      </Link>
                    </td>
                  </tr>
                );
              })}

            {loading ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-4 py-12 text-center text-sm text-slate-500"
                >
                  加载中…
                </td>
              </tr>
            ) : (
              !visibleRows.length && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-14 text-center text-sm text-slate-500"
                  >
                    {onlyWithRepairs ? "当前区间无报修记录" : "暂无周期统计数据"}
                  </td>
                </tr>
              )
            )}
          </tbody>

          {!loading && visibleRows.length > 0 && (
            <tfoot>
              <tr className="bg-slate-50 font-semibold text-slate-900">
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs">
                  {onlyWithRepairs ? "筛选合计" : "合计"}
                </td>
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-right font-mono tabular-nums">
                  {num(totals.repairServerCount)}
                </td>
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-right font-mono tabular-nums text-emerald-700">
                  {rate(totals.repairRate)}
                </td>
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-right font-mono tabular-nums">
                  {num(totals.replacementCount)}
                </td>
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-right font-mono tabular-nums text-blue-700">
                  {rate(totals.replacementRate)}
                </td>
                <td className="sticky bottom-0 z-10 border-t border-slate-200 bg-slate-50 px-4 py-2 text-right font-mono tabular-nums">
                  {num(totals.shippedCount)}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
