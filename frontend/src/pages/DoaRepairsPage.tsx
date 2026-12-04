import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSearch,
  Search,
  Wrench,
  X,
} from "lucide-react";
import * as XLSX from "xlsx";
import { doaApi } from "../api/doaApi";
import { HelpTooltip } from "../components/shared/HelpTooltip";
import type { DoaFilters, DoaRepairItem, DoaRepairQueryOptions } from "../types/doa";

type ChangeFilter = "all" | "replaced" | "unreplaced";

function filtersFrom(params: URLSearchParams): DoaFilters {
  const g = params.get("timeGranularity");
  return {
    dateFrom: params.get("dateFrom") || "",
    dateTo: params.get("dateTo") || "",
    acceptedDateFrom: params.get("acceptedDateFrom") || undefined,
    acceptedDateTo: params.get("acceptedDateTo") || undefined,
    customer: params.get("customer") || "",
    customerId: params.get("customerId") || "",
    model: params.get("model") || "",
    customers: params.getAll("customers"),
    customerIds: params.getAll("customerIds"),
    models: params.getAll("models"),
    timeGranularity: g === "year" || g === "day" ? g : "month",
  };
}

function value(v: unknown) {
  return v == null || v === ""
    ? "—"
    : typeof v === "object"
      ? JSON.stringify(v)
      : String(v);
}

function splitParts(text: string | undefined): string[] {
  return (text || "")
    .split("；")
    .map((s) => s.trim())
    .filter(Boolean);
}

function dashboardQuery(filters: DoaFilters) {
  return doaApi.buildQuery({
    ...filters,
    acceptedDateFrom: undefined,
    acceptedDateTo: undefined,
  });
}

export default function DoaRepairsPage() {
  const [params] = useSearchParams();
  const paramsKey = params.toString();
  const filters = useMemo(() => filtersFrom(new URLSearchParams(paramsKey)), [paramsKey]);
  const replacementOnly = params.get("replacementOnly") === "true";
  const unmatchedOnly = params.get("unmatchedOnly") === "true";

  const [items, setItems] = useState<DoaRepairItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalRepairCount, setTotalRepairCount] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [changeFilter, setChangeFilter] = useState<ChangeFilter>("all");
  const [duplicateOnly, setDuplicateOnly] = useState(false);
  const [rawExpanded, setRawExpanded] = useState(false);

  const limit = 50;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
    setSelectedIndex(null);
  }, [paramsKey, debouncedKeyword, changeFilter, duplicateOnly]);

  const queryOptions = useMemo<DoaRepairQueryOptions>(() => {
    const opts: DoaRepairQueryOptions = {};
    if (debouncedKeyword) opts.keyword = debouncedKeyword;
    if (!replacementOnly && changeFilter !== "all") {
      opts.hasChange = changeFilter === "replaced";
    }
    if (duplicateOnly) opts.duplicateOnly = true;
    return opts;
  }, [debouncedKeyword, replacementOnly, changeFilter, duplicateOnly]);

  const hasActiveLocalFilters = Boolean(
    debouncedKeyword || (!replacementOnly && changeFilter !== "all") || duplicateOnly,
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    const hasQueryOpts = Object.keys(queryOptions).length > 0;
    const request = hasQueryOpts
      ? doaApi.getRepairs(filters, page, limit, replacementOnly, unmatchedOnly, queryOptions)
      : doaApi.getRepairs(filters, page, limit, replacementOnly, unmatchedOnly);
    request
      .then((r) => {
        if (!active) return;
        setItems(r.items);
        setTotal(r.total);
        setTotalRepairCount(
          Number.isFinite(r.totalRepairCount) ? r.totalRepairCount : null,
        );
        setSelectedIndex(null);
      })
      .catch((error) => {
        if (!active) return;
        setLoadError(error instanceof Error ? error.message : "加载失败，请重试");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filters, page, limit, replacementOnly, unmatchedOnly, queryOptions]);

  const selected = selectedIndex !== null ? items[selectedIndex] ?? null : null;

  useEffect(() => {
    setRawExpanded(false);
  }, [selected?.id]);

  useEffect(() => {
    if (selectedIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedIndex(null);
      } else if (event.key === "ArrowUp" && selectedIndex > 0) {
        event.preventDefault();
        setSelectedIndex(selectedIndex - 1);
      } else if (event.key === "ArrowDown" && selectedIndex < items.length - 1) {
        event.preventDefault();
        setSelectedIndex(selectedIndex + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedIndex, items.length]);

  const exportRows = async () => {
    setExporting(true);
    setExportError("");
    try {
      const hasQueryOpts = Object.keys(queryOptions).length > 0;
      const allItems = hasQueryOpts
        ? await doaApi.getAllRepairs(filters, replacementOnly, 1000, unmatchedOnly, queryOptions)
        : await doaApi.getAllRepairs(filters, replacementOnly, 1000, unmatchedOnly);
      const rows = allItems.map((item) => ({
        ...item.data,
        DOA申报单号: item.doaCode || item.id,
        销售订单: item.salesOrder,
        序列号: item.materialSerial,
        受理日期: item.acceptedAt,
        单号申报日期: item.declarationDate,
        客户: item.customer,
        客户ID: item.customerId ?? "",
        机型: item.model,
        是否换件: item.hasChange || replacementOnly ? "是" : "否",
        不良现象: item.defectPhenomenon ?? "",
        "换下部件 PN": item.removedPartPn ?? "",
        描述: item.removedPartDesc ?? "",
        维修人: item.repairPerson ?? "",
        问题批次数量: item.repairCount,
        计入数量: item.countedRepairCount ?? "",
        备注: item.remark ?? "",
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(
        wb,
        ws,
        replacementOnly ? "DOA换件明细" : "DOA报修明细",
      );
      XLSX.writeFile(
        wb,
        `${replacementOnly ? "DOA换件明细" : "DOA报修明细"}_${new Date().toISOString().slice(0, 10)}.xlsx`,
      );
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "导出失败，请重试");
    } finally {
      setExporting(false);
    }
  };

  const pageTitle = unmatchedOnly
    ? "DOA 申报日期异常明细（不受日期筛选）"
    : replacementOnly
      ? "DOA 换件不良明细"
      : "DOA 报修明细";

  const totalPages = Math.max(1, Math.ceil(total / limit));
  const rangeStart = total ? (page - 1) * limit + 1 : 0;
  const rangeEnd = Math.min(total, page * limit);

  const selectedPns = splitParts(selected?.removedPartPn);
  const selectedDescs = splitParts(selected?.removedPartDesc);
  const conclusionText =
    selected && typeof selected.data?.problem_conclusion === "string"
      ? selected.data.problem_conclusion.trim()
      : "";

  return (
    <div className="min-h-screen bg-[#f4f6f5] text-slate-800">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex min-h-16 max-w-[1600px] flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Link
              to={`/doa?${dashboardQuery(filters)}`}
              aria-label="返回 DOA 看板"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-lg font-semibold text-slate-950">{pageTitle}</h1>
                <HelpTooltip label="查看报修明细计算说明">
                  <p>
                    有效报修为 5000 公司中判定结果为“是”、非待受理且问题批次数量非空的申报；条数和问题批次数量合计包含每条申报。计入数量用于计算报修率。
                  </p>
                  <p className="mt-1">
                    {unmatchedOnly
                      ? "单号日期无效的申报仍受客户、机型筛选，不计入报修率。"
                      : "同一销售订单、服务单和整机序列号的整机申报，计入最早有效申报的问题批次数量。"}
                  </p>
                  <p className="mt-1">
                    {replacementOnly
                      ? "换件明细仅包括同一服务单有未撤销“换上”或“换上-up”记录的有效报修，计入数量沿用报修去重规则；同一申报换下多个部件时同行展示，不重复计条数。"
                      : "表格采用语义复合列便于一屏浏览，导出 Excel 仍保留全部独立标准字段列。"}
                  </p>
                </HelpTooltip>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                当前筛选命中 {total.toLocaleString()} 条，问题批次数量{" "}
                {totalRepairCount?.toLocaleString() ?? "—"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={exportRows}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="size-4" />
            {exporting ? "导出中…" : "导出 Excel"}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-4 py-4 sm:px-6 lg:px-8">
        {(exportError || loadError) && (
          <p
            role="alert"
            className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {exportError || loadError}
          </p>
        )}

        <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xs">
          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/60 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 pr-1 text-sm font-semibold text-slate-700">
                <FileSearch className="size-4 text-blue-600" />
                <span>{replacementOnly ? "已换件 DOA 不良数据" : "合格 DOA 报修数据"}</span>
              </div>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="搜索单号 / 订单 / SN / PN / 不良现象 / 维修人…"
                  aria-label="搜索明细"
                  className="h-8 w-72 rounded-md border border-slate-200 bg-white pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100 sm:w-80"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput("")}
                    aria-label="清空搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              {!replacementOnly && (
                <div
                  role="group"
                  aria-label="换件状态筛选"
                  className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs"
                >
                  {(
                    [
                      ["all", "全部"],
                      ["replaced", "已换件"],
                      ["unreplaced", "未换件"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setChangeFilter(key)}
                      className={`rounded px-2.5 py-1 font-medium transition ${
                        changeFilter === key
                          ? "bg-blue-600 text-white shadow-2xs"
                          : "text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setDuplicateOnly((v) => !v)}
                className={`h-8 rounded-md border px-2.5 text-xs font-medium transition ${
                  duplicateOnly
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                }`}
              >
                仅看有多起报修
              </button>

              {hasActiveLocalFilters && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput("");
                    setDebouncedKeyword("");
                    setChangeFilter("all");
                    setDuplicateOnly(false);
                  }}
                  className="text-xs font-medium text-blue-600 hover:text-blue-700"
                >
                  重置表内筛选
                </button>
              )}
            </div>

            <span className="text-xs text-slate-500">
              {total > 0 ? `第 ${rangeStart}–${rangeEnd} 条 · 共 ${total.toLocaleString()} 条` : "暂无匹配记录"}
            </span>
          </div>

          {loading ? (
            <div className="px-4 py-16 text-center text-sm text-slate-400">加载中…</div>
          ) : (
            <div className="max-h-[calc(100vh-250px)] overflow-auto">
              <table className="w-full min-w-[1060px] border-separate border-spacing-0 text-left text-sm">
                <thead className="sticky top-0 z-20 bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="sticky left-0 z-30 border-b border-r border-slate-200 bg-slate-50 px-4 py-2.5 font-medium">
                      单据与设备
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-medium">
                      日期
                    </th>
                    <th className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-medium">
                      客户与机型
                    </th>
                    <th className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-medium">
                      不良现象
                    </th>
                    <th className="border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-medium">
                      换下部件
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 font-medium">
                      维修人
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-right font-medium">
                      数量
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((item, index) => {
                    const pns = splitParts(item.removedPartPn);
                    const isSelected = selectedIndex === index;
                    const countDiffers =
                      item.countedRepairCount !== undefined &&
                      item.countedRepairCount !== item.repairCount;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedIndex(index)}
                        className={`group cursor-pointer align-top transition-colors ${
                          isSelected ? "bg-blue-50/80" : "bg-white hover:bg-slate-50/90"
                        }`}
                      >
                        {/* 1. 单据与设备 (Sticky left) */}
                        <td
                          className={`sticky left-0 z-10 w-[230px] border-b border-r border-slate-100 px-4 py-3 ${
                            isSelected
                              ? "bg-blue-50"
                              : "bg-white group-hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold text-blue-600">
                              {value(item.doaCode || item.id)}
                            </span>
                            {!replacementOnly && item.hasChange && (
                              <span className="inline-flex items-center rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                                已换件
                              </span>
                            )}
                            {item.remark && (
                              <span className="inline-flex items-center rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 ring-1 ring-inset ring-amber-200">
                                {item.remark}
                              </span>
                            )}
                          </div>
                          <div
                            className="mt-1 truncate font-mono text-[11px] text-slate-500"
                            title={`${item.salesOrder || "—"} · ${item.materialSerial || "—"}`}
                          >
                            {value(item.salesOrder)}
                            <span className="mx-1 text-slate-300">·</span>
                            {value(item.materialSerial)}
                          </div>
                        </td>

                        {/* 2. 日期 */}
                        <td className="w-[140px] whitespace-nowrap border-b border-slate-100 px-3.5 py-3">
                          <div className="font-mono text-xs font-medium text-slate-800">
                            {value(item.declarationDate)}
                          </div>
                          <div
                            className="mt-1 font-mono text-[11px] text-slate-400"
                            title={`受理日期：${value(item.acceptedAt)}`}
                          >
                            受理 {value(item.acceptedAt)}
                          </div>
                        </td>

                        {/* 3. 客户与机型 */}
                        <td className="w-[210px] max-w-[220px] border-b border-slate-100 px-3.5 py-3">
                          <div
                            className="truncate text-xs font-medium text-slate-800"
                            title={item.customer || undefined}
                          >
                            {value(item.customer)}
                          </div>
                          <div
                            className="mt-1 truncate text-[11px] text-slate-500"
                            title={item.model || undefined}
                          >
                            {value(item.model)}
                          </div>
                        </td>

                        {/* 4. 不良现象 (2-line readable) */}
                        <td className="min-w-[240px] max-w-[340px] border-b border-slate-100 px-3.5 py-3">
                          <p
                            className="line-clamp-2 text-xs leading-5 text-slate-700"
                            title={item.defectPhenomenon || undefined}
                          >
                            {value(item.defectPhenomenon)}
                          </p>
                        </td>

                        {/* 5. 换下部件 (PN + 描述) */}
                        <td className="min-w-[210px] max-w-[290px] border-b border-slate-100 px-3.5 py-3">
                          {pns.length > 0 || item.removedPartDesc ? (
                            <div>
                              <div
                                className="flex flex-wrap items-center gap-1"
                                title={item.removedPartPn || undefined}
                              >
                                {pns.slice(0, 2).map((pn) => (
                                  <span
                                    key={pn}
                                    className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700"
                                  >
                                    {pn}
                                  </span>
                                ))}
                                {pns.length > 2 && (
                                  <span className="inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-blue-700">
                                    +{pns.length - 2}
                                  </span>
                                )}
                              </div>
                              <p
                                className="mt-1 line-clamp-1 text-[11px] text-slate-500"
                                title={item.removedPartDesc || undefined}
                              >
                                {value(item.removedPartDesc)}
                              </p>
                            </div>
                          ) : (
                            <span className="inline-flex items-center rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-400">
                              {item.hasChange || replacementOnly ? "—" : "未换件"}
                            </span>
                          )}
                        </td>

                        {/* 6. 维修人 */}
                        <td
                          className="w-[100px] whitespace-nowrap border-b border-slate-100 px-3.5 py-3 text-xs text-slate-700"
                          title={item.repairPerson || undefined}
                        >
                          {value(item.repairPerson)}
                        </td>

                        {/* 7. 数量 */}
                        <td className="w-[105px] whitespace-nowrap border-b border-slate-100 px-4 py-3 text-right">
                          <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                            {item.countedRepairCount ?? "—"}
                          </div>
                          <div
                            className={`mt-1 font-mono text-[11px] tabular-nums ${
                              countDiffers ? "font-medium text-amber-700" : "text-slate-400"
                            }`}
                          >
                            批次 {item.repairCount}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {!items.length && (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-4 py-16 text-center text-sm text-slate-400"
                      >
                        暂无{replacementOnly ? "换件" : "报修"}数据
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          <div className="flex items-center justify-between border-t border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
            <span>
              第 <span className="font-mono font-medium text-slate-800">{page}</span> /{" "}
              <span className="font-mono">{totalPages}</span> 页
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="size-3.5" />
                上一页
              </button>
              <button
                type="button"
                disabled={page * limit >= total}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                下一页
                <ChevronRight className="size-3.5" />
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Slide-over Detail Drawer */}
      {selected && selectedIndex !== null && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/25"
          onClick={() => setSelectedIndex(null)}
        >
          <aside
            role="dialog"
            aria-label={`DOA 记录详情 · ${selected.doaCode || selected.id}`}
            className="flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-mono text-base font-semibold text-slate-900">
                    DOA 记录详情 · {selected.doaCode || selected.id}
                  </h2>
                  {(selected.hasChange || replacementOnly) && (
                    <span className="inline-flex items-center rounded bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-200">
                      已换件
                    </span>
                  )}
                  {selected.remark && (
                    <span className="inline-flex items-center rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200">
                      {selected.remark}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 font-mono text-xs text-slate-500">
                  {value(selected.salesOrder)} · {value(selected.materialSerial)}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={selectedIndex <= 0}
                  onClick={() => setSelectedIndex(selectedIndex - 1)}
                  aria-label="上一条记录"
                  title="上一条 (↑)"
                  className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-35"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={selectedIndex >= items.length - 1}
                  onClick={() => setSelectedIndex(selectedIndex + 1)}
                  aria-label="下一条记录"
                  title="下一条 (↓)"
                  className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-35"
                >
                  <ChevronRight className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIndex(null)}
                  aria-label="关闭"
                  className="ml-1 rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {/* Drawer Content */}
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {/* 1. 故障现象 */}
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  不良现象
                </h3>
                <div className="mt-2 rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs leading-relaxed text-slate-800 whitespace-pre-wrap break-words">
                  {value(selected.defectPhenomenon)}
                </div>
                {conclusionText && conclusionText !== selected.defectPhenomenon && (
                  <div className="mt-2 rounded-md border border-blue-100 bg-blue-50/50 px-3 py-2 text-xs text-slate-700">
                    <span className="font-medium text-blue-800">分析结论：</span>
                    {conclusionText}
                  </div>
                )}
              </section>

              {/* 2. 换下部件与维修人 */}
              <section>
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <Wrench className="size-3.5 text-slate-400" />
                    换下部件与维修人
                  </h3>
                  <span className="text-xs text-slate-500">
                    维修人：
                    <span className="font-medium text-slate-800">
                      {value(selected.repairPerson)}
                    </span>
                  </span>
                </div>
                <div className="mt-2 rounded-md border border-slate-200 bg-white">
                  {selectedPns.length > 0 || selectedDescs.length > 0 ? (
                    <dl className="divide-y divide-slate-100 text-xs">
                      <div className="px-3.5 py-2.5">
                        <dt className="text-[11px] font-medium text-slate-500">换下部件 PN</dt>
                        <dd className="mt-1.5 flex flex-wrap gap-1.5">
                          {selectedPns.length > 0 ? (
                            selectedPns.map((pn) => (
                              <span
                                key={pn}
                                className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-medium text-slate-800"
                              >
                                {pn}
                              </span>
                            ))
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </dd>
                      </div>
                      <div className="px-3.5 py-2.5">
                        <dt className="text-[11px] font-medium text-slate-500">描述</dt>
                        <dd className="mt-1 space-y-1 text-slate-800">
                          {selectedDescs.length > 0 ? (
                            selectedDescs.map((desc) => (
                              <p key={desc} className="leading-relaxed">
                                {desc}
                              </p>
                            ))
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </dd>
                      </div>
                    </dl>
                  ) : (
                    <div className="px-3.5 py-3 text-xs text-slate-400">
                      {selected.hasChange || replacementOnly
                        ? "未匹配到换下部件记录"
                        : "该 DOA 报修无换件记录"}
                    </div>
                  )}
                </div>
              </section>

              {/* 3. 单据与设备信息 */}
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                  单据与设备信息
                </h3>
                <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-md border border-slate-200 bg-white p-3.5 text-xs">
                  <div>
                    <dt className="text-[11px] text-slate-400">DOA 申报单号</dt>
                    <dd className="mt-0.5 font-mono font-medium text-slate-800">
                      {value(selected.doaCode || selected.id)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">销售订单</dt>
                    <dd className="mt-0.5 font-mono text-slate-800">
                      {value(selected.salesOrder)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">序列号</dt>
                    <dd className="mt-0.5 font-mono text-slate-800">
                      {value(selected.materialSerial)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">机型</dt>
                    <dd className="mt-0.5 text-slate-800">{value(selected.model)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-[11px] text-slate-400">客户</dt>
                    <dd className="mt-0.5 text-slate-800">
                      {value(selected.customer)}
                      {selected.customerId ? (
                        <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                          ({selected.customerId})
                        </span>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">单号申报日期</dt>
                    <dd className="mt-0.5 font-mono text-slate-800">
                      {value(selected.declarationDate)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">受理日期</dt>
                    <dd className="mt-0.5 font-mono text-slate-800">
                      {value(selected.acceptedAt)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">问题批次数量</dt>
                    <dd className="mt-0.5 font-mono text-slate-800">{selected.repairCount}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-400">计入数量</dt>
                    <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                      {selected.countedRepairCount ?? "—"}
                    </dd>
                  </div>
                </dl>
              </section>

              {/* 4. 原始字段（默认折叠） */}
              <section className="rounded-md border border-slate-200 bg-white">
                <button
                  type="button"
                  onClick={() => setRawExpanded((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  <span>原始网关字段（{Object.keys(selected.data).length} 项）</span>
                  <ChevronDown
                    className={`size-4 text-slate-400 transition-transform ${
                      rawExpanded ? "rotate-180" : ""
                    }`}
                  />
                </button>
                {rawExpanded && (
                  <div className="border-t border-slate-100">
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-slate-100">
                        {Object.entries(selected.data).map(([k, v]) => (
                          <tr key={k}>
                            <th className="w-40 bg-slate-50 px-3 py-2 font-mono text-[11px] font-medium text-slate-500">
                              {k}
                            </th>
                            <td className="break-all px-3 py-2 font-mono text-[11px] text-slate-700">
                              {value(v)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
