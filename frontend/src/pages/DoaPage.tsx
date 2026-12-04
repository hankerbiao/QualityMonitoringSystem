import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  Download,
  Filter,
  Home,
  Info,
  RotateCcw,
} from "lucide-react";
import { doaApi } from "../api/doaApi";
import { readDoaCache, readDoaOptionsCache, writeDoaCache, writeDoaOptionsCache } from "../api/doaCache";
import type {
  DoaDashboard,
  DoaFilters,
  DoaOptions,
  DoaTimeGranularity,
} from "../types/doa";
import { DashboardSwitcher } from "../components/shared/DashboardSwitcher";
import { DashboardLoading } from "../components/shared/DashboardLoading";
import { HelpTooltip } from "../components/shared/HelpTooltip";
import { DateRangePicker } from "../components/shared/DateRangePicker";
import { MultiSelect } from "../components/shared/MultiSelect";
import { DoaReportSection } from "../components/doa/DoaReportSection";
import { DoaPeriodTable } from "../components/doa/DoaPeriodTable";
import { buildDoaWorkbook } from "../components/doa/exportData";
import { useAuth } from "../context/AuthContext";
import { formatLocalDate, recentDateRange } from "../utils/dateRange";
import * as XLSX from "xlsx";


function granularityForRange(from: string, to: string): DoaTimeGranularity {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start < 31 * 86400000
    ? "day"
    : "month";
}
function defaultFilters(): DoaFilters {
  const { from: dateFrom, to: dateTo } = recentDateRange(30);
  return {
    dateFrom,
    dateTo,
    customer: "",
    customerId: "",
    model: "",
    customers: [],
    customerIds: [],
    models: [],
    timeGranularity: granularityForRange(dateFrom, dateTo),
  };
}
function readFilters(params: URLSearchParams): DoaFilters {
  const granularity = params.get("timeGranularity");
  const defaults = defaultFilters();
  const dateFrom = params.get("dateFrom") || defaults.dateFrom;
  const dateTo = params.get("dateTo") || defaults.dateTo;
  return {
    dateFrom,
    dateTo,
    acceptedDateFrom: params.get("acceptedDateFrom") || undefined,
    acceptedDateTo: params.get("acceptedDateTo") || undefined,
    customer: params.get("customer") || "",
    customerId: "",
    model: params.get("model") || "",
    customers: params.getAll("customers"),
    customerIds: [],
    models: params.getAll("models"),
    timeGranularity:
      granularity === "year" || granularity === "day" || granularity === "month"
        ? granularity : granularityForRange(dateFrom, dateTo),
  };
}
function num(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(
    value,
  );
}
function rate(value: number | null) {
  return value == null ? "—" : `${value.toFixed(2)}%`;
}
function formatDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function Stat({
  label,
  value,
  detail,
  accent,
  help,
}: {
  label: string;
  value: ReactNode;
  detail: ReactNode;
  accent: string;
  help?: ReactNode;
}) {
  return (
    <div className="min-w-0 px-3 py-2 sm:px-4">
      <p className="flex items-center gap-1 text-xs font-semibold text-slate-600">
        <span className={`h-2 w-2 rounded-full ${accent}`} />
        {label}
        {help && <HelpTooltip label={`查看${label}说明`}>{help}</HelpTooltip>}
      </p>
      <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-slate-950 sm:text-2xl">
        {value}
      </p>
      <div className="mt-0.5 min-h-4 text-xs leading-4 text-slate-500">
        {detail}
      </div>
    </div>
  );
}

export default function DoaPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [filters, setFilters] = useState<DoaFilters>(() => readFilters(params));
  const [options, setOptions] = useState<DoaOptions>({
    customers: [],
    models: [],
    customerIds: [],
  });
  const [data, setData] = useState<DoaDashboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [matchedExporting, setMatchedExporting] = useState(false);
  const [reportExporting, setReportExporting] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(true);
  const [unmatchedExpanded, setUnmatchedExpanded] = useState(false);
  const requestId = useRef(0);
  const reportExportInProgress = useRef(false);
  const canExportAudit = user?.role === "admin" || user?.dashboardPermissions?.includes("doa-repairs");
  const cacheScope = user?.username || user?.itcode
    ? JSON.stringify([user.username || user.itcode, user.role, user.basePermissions?.slice().sort() ?? null, user.dashboardPermissions?.slice().sort() ?? []])
    : "";
  const load = useCallback(async (next: DoaFilters) => {
    const current = ++requestId.current;
    const cached = readDoaCache(cacheScope, next);
    if (cached) {
      setData(cached);
      setLoading(false);
      setError("");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await doaApi.getDashboard(next);
      if (current === requestId.current) {
        writeDoaCache(cacheScope, next, result);
        setData(result);
      }
    } catch (err) {
      if (current === requestId.current) {
        setData(null);
        const message = err instanceof Error ? err.message : "DOA 数据加载失败";
        setError(message);
      }
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [cacheScope]);
  useEffect(() => {
    let active = true;
    const cachedOptions = readDoaOptionsCache(cacheScope);
    if (cachedOptions) setOptions(cachedOptions);
    else doaApi.getOptions().then(result => {
      if (active) {
        writeDoaOptionsCache(cacheScope, result);
        setOptions(result);
      }
    }).catch(() => undefined);
    load(filters);
    return () => { active = false; };
  }, [load, cacheScope]);
  const apply = (patch: Partial<DoaFilters>) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    setParams(new URLSearchParams(doaApi.buildQuery(next)));
    load(next);
  };
  const exportAudit = async () => {
    setExporting(true);
    setExportError("");
    try {
      const audit = await doaApi.getAudit(filters);
      const flat = (row: Record<string, unknown>) => Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, value != null && typeof value === "object" ? JSON.stringify(value) : value]),
      );
      const workbook = XLSX.utils.book_new();
      const scs = audit.repairs.map(({ raw, ...row }) => flat({ ...raw, ...row }));
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(scs), "SCS申报");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(audit.orders.map(flat)), "实际交付批次");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(audit.changes.map(flat)), "关联换件记录");
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
        ["计算口径", "出货量来自 SAP KK 交付批次的实际发货数量 LFIMG"],
        ["时间", "报修按 DOA 申报单号中的日期，出货按 SAP 实际发货日期 WADAT"],
        ["筛选", filterSummary],
        ["说明", "整机 DOA 按销售订单、服务单和整机序列号去重，取最早有效申报的问题批次数量。异常日期单独列示。出货明细按 SAP 交付批次去重。"],
      ]), "计算说明");
      XLSX.writeFile(workbook, `DOA核对数据_${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "导出失败");
    } finally {
      setExporting(false);
    }
  };
  const exportValidDoa = async () => {
    if (!canExportAudit || loading || matchedExporting || !data?.summary.matchedRepairRecords) return;
    setMatchedExporting(true);
    setExportError("");
    try {
      const audit = await doaApi.getAudit(filters);
      if (audit.repairs.length !== data.summary.matchedRepairRecords) {
        throw new Error("看板与有效申报条数不一致，请刷新后重试");
      }
      const rows = audit.repairs.map((item) => ({
        申报编号: item.doaCode || item.id,
        销售订单: item.salesOrder,
        服务单号: String(item.raw.service_uid ?? ""),
        序列号: String(item.raw.sugon_sn || item.raw.spare_part_sn || ""),
        主机型号: String(item.raw.host_model ?? ""),
        受理日期: item.acceptedAt,
        单号申报日期: item.declarationDate ?? "",
        问题批次数量: Number(String(item.repairCount).replace(/,/g, "")),
        计入数量: item.countedRepairCount ?? "",
        备注: item.remark ?? "",
      }));
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), "有效DOA申报");
      XLSX.writeFile(workbook, `有效DOA申报_${formatLocalDate(new Date())}.xlsx`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "有效 DOA 申报导出失败，请重试");
    } finally {
      setMatchedExporting(false);
    }
  };
  const exportReport = async () => {
    if (!data || loading || reportExportInProgress.current) return;
    reportExportInProgress.current = true;
    setReportExporting(true);
    setExportError("");
    try {
      const [orders, details] = await Promise.all([
        doaApi.getAllOrders(filters),
        canExportAudit ? Promise.all([
          doaApi.getAllRepairs(filters),
          doaApi.getAllRepairs(filters, true),
          doaApi.getAllRepairs(filters, false, 1000, true),
        ]).then(([repairs, replacements, unmatchedDates]) => ({ repairs, replacements, unmatchedDates })) : Promise.resolve(null),
      ]);
      const sameTotal = (a: number, b: number) => Math.abs(a - b) < 0.00001;
      const totalRepairs = (items: { repairCount: number }[]) => items.reduce((total, item) => total + item.repairCount, 0);
      const countedRepairs = (items: { repairCount: number; countedRepairCount?: number }[]) =>
        items.reduce((total, item) => total + (item.countedRepairCount ?? item.repairCount), 0);
      if (!sameTotal(orders.reduce((total, item) => total + item.quantity, 0), data.summary.shippedCount)
        || (details && (!sameTotal(countedRepairs(details.repairs), data.summary.repairCount)
          || !sameTotal(countedRepairs(details.replacements), data.summary.replacementCount)
          || details.unmatchedDates.length !== data.summary.invalidDeclarationDateRecords
          || !sameTotal(totalRepairs(details.unmatchedDates), data.summary.invalidDeclarationDateQuantity)))) {
        throw new Error("看板与明细数据已发生变化，请稍后重试或重新登录后再导出");
      }
      XLSX.writeFile(buildDoaWorkbook(data, filters, orders, details), `DOA质量报表_${formatLocalDate(new Date())}.xlsx`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "导出失败，请重试");
    } finally {
      reportExportInProgress.current = false;
      setReportExporting(false);
    }
  };
  const summary = data?.summary;
  const selectedModels = filters.models?.length ? filters.models : filters.model ? [filters.model] : [];
  const invalidDateQuantity = summary?.invalidDeclarationDateQuantity ?? 0;
  const unmatchedModelQuantity = data?.byModel.find(item => item.key === "未匹配机型")?.repairCount ?? 0;
  const filterSummary = [
    `日期 ${filters.dateFrom || filters.dateTo
      ? `${filters.dateFrom || "不限"} 至 ${filters.dateTo || "不限"}`
      : "全部日期"}`,
    ...(filters.acceptedDateFrom || filters.acceptedDateTo
      ? [
          `受理 ${filters.acceptedDateFrom || "不限"} 至 ${filters.acceptedDateTo || "不限"}`,
        ]
      : []),
    (filters.customers?.length ? filters.customers.join("、") : filters.customer) || "全部客户",
    selectedModels.join("、") || "全部机型",
    filters.timeGranularity === "year"
      ? "按年"
      : filters.timeGranularity === "day"
        ? "按日"
        : "按月",
  ].join(" · ");
  return (
    <div className="min-h-screen bg-[#f4f6f5] text-slate-800 dark:bg-[var(--surface-page)]">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex min-h-14 max-w-[1600px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to="/"
              aria-label="返回首页"
              title="返回首页"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
            >
              <Home className="size-4" />
              返回首页
            </Link>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold text-slate-950">
                DOA 质量看板
              </h1>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                <span className="text-slate-600">5000 公司销售订单 · SCS 判定结果</span>
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                  <Clock className="size-3" aria-hidden="true" />
                  数据更新至 {formatDateTime(summary?.latestDataAt)}
                </span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void exportReport()}
              disabled={loading || !data || reportExporting}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="size-4" aria-hidden="true" />
              {reportExporting ? "导出中…" : "导出 Excel"}
            </button>
            {!loading && !error && (invalidDateQuantity > 0 || unmatchedModelQuantity > 0) && (
              <button
                type="button"
                aria-expanded={unmatchedExpanded}
                aria-controls={unmatchedExpanded ? "doa-unmatched-data" : undefined}
                onClick={() => setUnmatchedExpanded((expanded) => !expanded)}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-sm font-medium text-amber-900 transition hover:bg-amber-100"
              >
                <AlertTriangle className="size-4" aria-hidden="true" />
                未匹配数据
                <ChevronDown className={`size-4 transition-transform ${unmatchedExpanded ? "rotate-180" : ""}`} aria-hidden="true" />
              </button>
            )}
            <DashboardSwitcher />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-[1600px] space-y-2.5 px-4 py-3 sm:px-6 lg:px-8">
        <section className="border-y border-slate-200 bg-white">
          <div className="flex min-h-10 items-center justify-between gap-3 px-3 sm:px-4">
            <button
              type="button"
              aria-expanded={filtersExpanded}
              aria-controls={filtersExpanded ? "doa-filter-controls" : undefined}
              onClick={() => setFiltersExpanded((expanded) => !expanded)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <Filter className="size-4 shrink-0 text-emerald-700" />
              <span className="shrink-0 text-sm font-semibold text-slate-800">
                筛选条件
              </span>
              <span className="truncate text-xs text-slate-500">{filterSummary}</span>
              <ChevronDown
                className={`size-4 shrink-0 text-slate-500 transition-transform ${filtersExpanded ? "rotate-180" : ""}`}
              />
            </button>
            <button
              type="button"
              onClick={() => apply(defaultFilters())}
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-slate-600 transition-colors hover:text-emerald-700"
            >
              <RotateCcw className="size-3.5" />
              重置
            </button>
          </div>
          {filtersExpanded && (
            <div
              id="doa-filter-controls"
              className="border-t border-slate-100 px-3 py-2 sm:px-4"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:flex md:flex-wrap md:items-end">
                <div className="min-w-0 sm:col-span-2 md:w-[300px]">
                  <DateRangePicker
                    label="统计日期"
                    labelHelp={
                      <HelpTooltip label="查看统计日期说明">
                        报修和换件按 DOA 申报单号中的日期筛选（如 KX202612010016 对应 2026-12-01）。出货按 SAP 实际发货日期筛选。
                      </HelpTooltip>
                    }
                    from={filters.dateFrom}
                    to={filters.dateTo}
                    disabled={loading}
                    onChange={(dateFrom, dateTo) =>
                      apply({ dateFrom, dateTo, timeGranularity: granularityForRange(dateFrom, dateTo) })
                    }
                  />
                </div>
                <div className="min-w-0 md:w-[200px]">
                  <MultiSelect
                    label="客户"
                    options={data?.customerOptions ?? options.customers}
                    optionLabels={data?.customerOptionLabels}
                    value={filters.customers?.length ? filters.customers : filters.customer ? [filters.customer] : []}
                    onChange={(customers) => apply({ customers, customer: "" })}
                  />
                </div>
                <div className="min-w-0 md:w-[200px]">
                  <MultiSelect
                    label="机型"
                    options={data?.modelOptions ?? data?.byModel.map((item) => item.key) ?? []}
                    value={selectedModels}
                    onChange={(models) => apply({ models, model: "" })}
                  />
                </div>
              </div>
            </div>
          )}
        </section>
        {error && (
          <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}
        {exportError && <div role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{exportError}</div>}
        {!error && (loading ? <DashboardLoading dashboard="DOA" /> : <>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-sm font-semibold text-slate-950">质量概览</h2>
          <HelpTooltip label="查看 DOA 质量概览说明">出货按 SAP 发货日期 WADAT 筛选。有效报修的销售订单号以 XNC 开头，判定结果为“是”、非待受理且问题批次数量有效的申报。报修日期取自申报单号，如 KX202611240016 对应 2026-11-24。</HelpTooltip>
        </div>
        {summary && invalidDateQuantity > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
            <p role="status" className="flex min-w-0 items-start gap-2">
              <Info className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
              <span>有 <strong>{num(summary.invalidDeclarationDateRecords)}</strong> 条申报的单号日期无法解析，已排除。异常条数不受日期筛选。</span>
            </p>
            {canExportAudit && <Link className="shrink-0 font-medium text-blue-700 underline-offset-2 hover:underline focus-visible:underline"
              to={`/doa/repairs?${doaApi.buildQuery(filters, { unmatchedOnly: "true" })}`}>查看待确认明细</Link>}
          </div>
        )}
        <section aria-label="质量概览指标" className="grid grid-cols-2 divide-x divide-y divide-slate-200 border border-slate-200 bg-white lg:grid-cols-4 lg:divide-y-0">
          <Stat
            label="DOA 报修率"
            value={loading ? "…" : rate(summary?.repairRate ?? null)}
            detail={loading ? "加载中" : (
              <>
                报修数据{" "}
                <Link
                  className="font-medium text-blue-700 underline-offset-2 hover:underline"
                  to={`/doa/repairs?${doaApi.buildQuery(filters)}`}
                >
                  {num(summary?.repairCount ?? 0)}
                </Link>
              </>
            )}
            help="DOA 报修率 = 有效报修去重后的问题批次数量之和 ÷ 所选条件下实际出货量之和 × 100%。同一销售订单、服务单和整机序列号的整机申报，取最早有效申报的数量。出货数量为 0 时显示“—”。"
            accent="bg-emerald-600"
          />
          <Stat
            label="DOA 换件率"
            value={loading ? "…" : rate(summary?.replacementRate ?? null)}
            detail={loading ? "加载中" : (
              <>
                换件不良{" "}
                <Link
                  className="font-medium text-blue-700 underline-offset-2 hover:underline"
                  to={`/doa/repairs?${doaApi.buildQuery(filters, { replacementOnly: "true" })}`}
                >
                  {num(summary?.replacementCount ?? 0)}
                </Link>
                {" "}· 已换件 {num(summary?.replacementRecordCount ?? 0)} 条
              </>
            )}
            help="DOA 换件率 = 有有效换件记录的报修问题批次数量之和 ÷ 实际出货量之和 × 100%。有效换件指同一服务单中未撤销的“换上”或“换上-up”记录；同一报修不因多条换件记录重复计数。"
            accent="bg-sky-600"
          />
          <Stat
            label="出货数量"
            value={loading ? "…" : <Link className="text-blue-700 hover:underline" to={`/doa/orders?${doaApi.buildQuery(filters)}`}>{num(summary?.shippedCount ?? 0)}</Link>}
            detail=""
            accent="bg-indigo-500"
            help="出货量按 5000 公司 SAP KK 实际发货日期筛选，按交付批次去重后汇总 LFIMG。按客户筛选时，通过销售订单号关联 SCS DOA 的客户。"
          />
          <Stat
            label="有效 DOA 申报"
            value={loading ? "…" : num(summary?.matchedRepairRecords ?? 0)}
            detail={canExportAudit && (
              <button
                type="button"
                aria-label="导出有效 DOA 申报"
                onClick={exportValidDoa}
                disabled={loading || matchedExporting || !summary?.matchedRepairRecords}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="size-3.5" aria-hidden="true" />
                {matchedExporting ? "导出中…" : "导出明细"}
              </button>
            )}
            accent="bg-amber-500"
            help="统计当前筛选范围内销售订单号以 XNC 开头、符合 DOA 报修条件的申报条数。"
          />
        </section>
        {unmatchedExpanded && (invalidDateQuantity > 0 || unmatchedModelQuantity > 0) && <section id="doa-unmatched-data" aria-label="未匹配数据" className="border border-amber-200 bg-amber-50/70 text-sm text-amber-950">
          <div className="flex items-center gap-2 border-b border-amber-200 px-4 py-2 font-semibold">
            <AlertTriangle className="size-4 shrink-0 text-amber-700" />未匹配数据
          </div>
          <div className="grid divide-y divide-amber-200/70 lg:grid-flow-col lg:auto-cols-fr lg:divide-x lg:divide-y-0">
            {invalidDateQuantity > 0 && <div className="flex min-w-0 flex-col items-start gap-1 px-4 py-2">
              <p>无法确定单号申报日期的报修 {num(summary?.invalidDeclarationDateRecords ?? 0)} 条，问题批次数量 {num(invalidDateQuantity)}。<span className="text-amber-800">不受日期筛选，不计入当前报修率。</span></p>
              {(summary?.invalidDeclarationDateRecords ?? 0) > 0 && <Link className="shrink-0 font-medium text-blue-700 underline" to={`/doa/repairs?${doaApi.buildQuery(filters, { unmatchedOnly: "true" })}`}>查看申报日期异常明细</Link>}
            </div>}
            {unmatchedModelQuantity > 0 && <div className="flex min-w-0 flex-col items-start gap-1 px-4 py-2">
              <p>无法归属机型的有效报修，问题批次数量 {num(unmatchedModelQuantity)}。</p>
              <Link className="shrink-0 font-medium text-blue-700 underline" to={`/doa/repairs?${doaApi.buildQuery({ ...filters, model: "", models: ["未匹配机型"] })}`}>查看未匹配机型明细</Link>
            </div>}
          </div>
        </section>}
        <DoaReportSection
          data={data}
          filters={filters}
          loading={loading}
          onQuickFilter={(dimension, key) =>
            dimension === "customer"
              ? apply({ customers: [key], customer: "" })
              : apply({ models: [key], model: "" })
          }
        />
        <DoaPeriodTable
          trend={data?.trend ?? []}
          filters={filters}
          loading={loading}
          canExportAudit={canExportAudit}
          exporting={exporting}
          onExportAudit={() => void exportAudit()}
        />
        </>)}
      </main>
    </div>
  );
}
