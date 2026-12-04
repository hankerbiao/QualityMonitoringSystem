import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  BarChart3,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  Filter,
  Layers,
  ListOrdered,
  Search,
  X,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { doaApi } from "../../api/doaApi";
import type {
  DoaDashboard,
  DoaDimensionItem,
  DoaFilters,
  DoaPartCount,
  DoaTrendItem,
} from "../../types/doa";
import { HelpTooltip } from "../shared/HelpTooltip";

type RankingDimension = "customer" | "model";
type RankingMetric = "repairRate" | "replacementRate" | "repairCount" | "replacementCount";

interface DoaReportSectionProps {
  data: DoaDashboard | null;
  filters: DoaFilters;
  loading: boolean;
  onQuickFilter: (dimension: RankingDimension, key: string) => void;
}

const PART_TYPE_PALETTE = [
  "#047857",
  "#0284c7",
  "#d97706",
  "#4f46e5",
  "#0d9488",
  "#e11d48",
];
const OTHER_SLICE_COLOR = "#94a3b8";

function num(value: number) {
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value);
}

function compactNum(value: number) {
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, "")}w`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
}

function rate(value: number | null) {
  return value == null ? "—" : `${value.toFixed(2)}%`;
}

function pct(value: number, total: number) {
  if (total <= 0) return "0.0%";
  return `${((value / total) * 100).toFixed(1)}%`;
}

function periodLabel(value: string) {
  if (value.length === 7) return value.replace("-", ".");
  if (value.length === 10) return value.slice(5).replace("-", ".");
  return value;
}

interface TrendTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: DoaTrendItem }>;
  label?: string;
}

function TrendTooltip({ active, payload, label }: TrendTooltipProps) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div
      className="min-w-[196px] rounded-lg border px-3 py-2.5 text-xs shadow-md"
      style={{
        backgroundColor: "var(--chart-tooltip-background)",
        borderColor: "var(--chart-tooltip-border)",
        color: "var(--chart-tooltip-text)",
      }}
    >
      <div className="mb-2 flex items-center justify-between border-b border-slate-200/70 pb-1.5 font-semibold">
        <span>周期 {label}</span>
        <span className="font-mono text-[11px] font-normal text-slate-500">
          出货 {num(row.shippedCount)}
        </span>
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <span className="size-2 rounded-full bg-emerald-600" />
            DOA 报修率
          </span>
          <span className="font-mono font-semibold tabular-nums text-emerald-700">
            {rate(row.repairRate)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 pl-3.5 text-[11px] text-slate-500">
          <span>报修批次 / 服务器</span>
          <span className="font-mono tabular-nums">
            {num(row.repairCount)} / {num(row.repairServerCount)} 台
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 pt-0.5">
          <span className="inline-flex items-center gap-1.5 text-slate-600">
            <span className="size-2 rounded-full bg-blue-600" />
            DOA 换件率
          </span>
          <span className="font-mono font-semibold tabular-nums text-blue-700">
            {rate(row.replacementRate)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4 pl-3.5 text-[11px] text-slate-500">
          <span>换件不良数量</span>
          <span className="font-mono tabular-nums">{num(row.replacementCount)}</span>
        </div>
      </div>
    </div>
  );
}

function DoaTrendCard({
  trend,
  summaryRepairRate,
  summaryReplacementRate,
  loading,
}: {
  trend: DoaTrendItem[];
  summaryRepairRate: number | null;
  summaryReplacementRate: number | null;
  loading: boolean;
}) {
  const [showRepairRate, setShowRepairRate] = useState(true);
  const [showReplacementRate, setShowReplacementRate] = useState(true);
  const [showShipped, setShowShipped] = useState(true);

  const peaks = useMemo(() => {
    let maxRepair: DoaTrendItem | null = null;
    let maxReplacement: DoaTrendItem | null = null;
    for (const item of trend) {
      if (
        item.repairRate != null &&
        (maxRepair == null || item.repairRate > (maxRepair.repairRate ?? -1))
      ) {
        maxRepair = item;
      }
      if (
        item.replacementRate != null &&
        (maxReplacement == null ||
          item.replacementRate > (maxReplacement.replacementRate ?? -1))
      ) {
        maxReplacement = item;
      }
    }
    return { maxRepair, maxReplacement };
  }, [trend]);

  const referenceRate = showRepairRate
    ? summaryRepairRate
    : showReplacementRate
      ? summaryReplacementRate
      : null;
  const referenceColor = showRepairRate
    ? "var(--chart-series-green)"
    : "var(--chart-series-blue)";

  return (
    <div className="flex h-full min-w-0 flex-col rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 sm:px-4">
        <div className="flex items-center gap-1.5">
          <BarChart3 className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">报修与换件趋势</h2>
          <HelpTooltip label="查看报修与换件趋势说明">
            报修按申报单号日期，出货按实际发货日期，分别归入日、月或年。每期报修率 = 当期去重后的报修问题批次数量 ÷ 当期实际出货量 × 100%；换件率使用当期有效换件报修的问题批次数量作为分子。出货数量为 0 时不显示比率，日期无效的申报不计入趋势。
          </HelpTooltip>
        </div>
        <div
          role="group"
          aria-label="趋势图指标开关"
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={showRepairRate}
            onClick={() => setShowRepairRate((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium transition-colors ${
              showRepairRate
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-slate-200 bg-white text-slate-400 hover:bg-slate-50 hover:text-slate-600"
            }`}
          >
            <span
              className={`size-2 rounded-full ${showRepairRate ? "bg-emerald-600" : "bg-slate-300"}`}
            />
            报修率
          </button>
          <button
            type="button"
            aria-pressed={showReplacementRate}
            onClick={() => setShowReplacementRate((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium transition-colors ${
              showReplacementRate
                ? "border-blue-200 bg-blue-50 text-blue-800"
                : "border-slate-200 bg-white text-slate-400 hover:bg-slate-50 hover:text-slate-600"
            }`}
          >
            <span
              className={`size-2 rounded-full ${showReplacementRate ? "bg-blue-600" : "bg-slate-300"}`}
            />
            换件率
          </button>
          <button
            type="button"
            aria-pressed={showShipped}
            onClick={() => setShowShipped((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium transition-colors ${
              showShipped
                ? "border-slate-300 bg-slate-100 text-slate-700"
                : "border-slate-200 bg-white text-slate-400 hover:bg-slate-50 hover:text-slate-600"
            }`}
          >
            <span
              className={`h-2.5 w-1.5 rounded-[1px] ${showShipped ? "bg-slate-400" : "bg-slate-300"}`}
            />
            出货量
          </button>
        </div>
      </div>

      <div className="min-h-[276px] flex-1 px-2 pb-2 pt-3 sm:px-4">
        {loading ? (
          <div className="flex h-[260px] items-center justify-center text-sm text-slate-500">
            加载中…
          </div>
        ) : !trend.length ? (
          <div className="flex h-[260px] items-center justify-center text-sm text-slate-500">
            暂无周期趋势数据
          </div>
        ) : (
          <div className="h-[268px] w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <ComposedChart
                data={trend}
                margin={{ top: 8, right: showShipped ? 4 : 12, bottom: 2, left: 0 }}
              >
                <CartesianGrid
                  stroke="var(--chart-grid)"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="period"
                  tickFormatter={periodLabel}
                  tick={{ fontSize: 11, fill: "var(--chart-label)" }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={24}
                />
                {(showRepairRate || showReplacementRate) && (
                  <YAxis
                    yAxisId="rate"
                    tickFormatter={(value: number) => `${value}%`}
                    tick={{ fontSize: 11, fill: "var(--chart-label)" }}
                    tickLine={false}
                    axisLine={false}
                    width={48}
                    domain={[0, "auto"]}
                  />
                )}
                {showShipped && (
                  <YAxis
                    yAxisId="volume"
                    orientation="right"
                    tickFormatter={(value: number) => compactNum(value)}
                    tick={{ fontSize: 11, fill: "var(--chart-label)" }}
                    tickLine={false}
                    axisLine={false}
                    width={42}
                    domain={[0, "auto"]}
                  />
                )}
                <Tooltip
                  content={<TrendTooltip />}
                  cursor={{ fill: "var(--chart-hover)", fillOpacity: 0.45 }}
                />
                {showShipped && (
                  <Bar
                    yAxisId="volume"
                    dataKey="shippedCount"
                    name="出货量"
                    fill="var(--chart-grid)"
                    fillOpacity={0.75}
                    maxBarSize={22}
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                )}
                {referenceRate != null && (
                  <ReferenceLine
                    yAxisId="rate"
                    y={referenceRate}
                    stroke={referenceColor}
                    strokeDasharray="4 4"
                    strokeOpacity={0.45}
                  />
                )}
                {showRepairRate && (
                  <Line
                    yAxisId="rate"
                    type="monotone"
                    dataKey="repairRate"
                    stroke="var(--chart-series-green)"
                    strokeWidth={2.25}
                    dot={
                      trend.length <= 16
                        ? { r: 3, fill: "var(--chart-series-green)", strokeWidth: 0 }
                        : false
                    }
                    activeDot={{
                      r: 4.5,
                      fill: "var(--chart-series-green)",
                      stroke: "var(--chart-tooltip-background)",
                      strokeWidth: 2,
                    }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                )}
                {showReplacementRate && (
                  <Line
                    yAxisId="rate"
                    type="monotone"
                    dataKey="replacementRate"
                    stroke="var(--chart-series-blue)"
                    strokeWidth={2.25}
                    dot={
                      trend.length <= 16
                        ? { r: 3, fill: "var(--chart-series-blue)", strokeWidth: 0 }
                        : false
                    }
                    activeDot={{
                      r: 4.5,
                      fill: "var(--chart-series-blue)",
                      stroke: "var(--chart-tooltip-background)",
                      strokeWidth: 2,
                    }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {!loading && trend.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-slate-100 bg-slate-50/70 px-3 py-2 text-xs sm:px-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {peaks.maxRepair && (
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="text-slate-500">报修峰值</span>
                <span className="font-mono font-semibold tabular-nums text-emerald-700">
                  {rate(peaks.maxRepair.repairRate)}
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  ({periodLabel(peaks.maxRepair.period)})
                </span>
              </span>
            )}
            {peaks.maxReplacement && (
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="text-slate-500">换件峰值</span>
                <span className="font-mono font-semibold tabular-nums text-blue-700">
                  {rate(peaks.maxReplacement.replacementRate)}
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  ({periodLabel(peaks.maxReplacement.period)})
                </span>
              </span>
            )}
          </div>
          {referenceRate != null && (
            <span className="inline-flex items-center gap-1.5 text-slate-500">
              <span
                className="inline-block w-3 border-t border-dashed"
                style={{ borderColor: referenceColor }}
                aria-hidden="true"
              />
              区间均值
              <span className="font-mono font-medium tabular-nums text-slate-700">
                {rate(referenceRate)}
              </span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const RANKING_METRIC_OPTIONS: Array<{
  key: RankingMetric;
  label: string;
  tone: "emerald" | "sky";
  isRate: boolean;
}> = [
  { key: "repairRate", label: "报修率", tone: "emerald", isRate: true },
  { key: "replacementRate", label: "换件率", tone: "sky", isRate: true },
  { key: "repairCount", label: "报修数", tone: "emerald", isRate: false },
  { key: "replacementCount", label: "换件数", tone: "sky", isRate: false },
];

function DoaRankingCard({
  byCustomer,
  byModel,
  filters,
  loading,
  onQuickFilter,
}: {
  byCustomer: DoaDimensionItem[];
  byModel: DoaDimensionItem[];
  filters: DoaFilters;
  loading: boolean;
  onQuickFilter: (dimension: RankingDimension, key: string) => void;
}) {
  const [dimension, setDimension] = useState<RankingDimension>("customer");
  const [metric, setMetric] = useState<RankingMetric>("repairRate");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const metricConfig =
    RANKING_METRIC_OPTIONS.find((item) => item.key === metric) ??
    RANKING_METRIC_OPTIONS[0];
  const isSky = metricConfig.tone === "sky";

  const sourceItems = dimension === "customer" ? byCustomer : byModel;
  const trimmedQuery = query.trim().toLowerCase();

  const sortedItems = useMemo(() => {
    const list = [...sourceItems].sort((a, b) => {
      const av = a[metric] ?? -1;
      const bv = b[metric] ?? -1;
      if (bv !== av) return bv - av;
      return b.shippedCount - a.shippedCount;
    });
    if (!trimmedQuery) return list;
    return list.filter((item) =>
      (item.key || "未填写").toLowerCase().includes(trimmedQuery),
    );
  }, [sourceItems, metric, trimmedQuery]);

  const visibleItems =
    trimmedQuery || showAll ? sortedItems : sortedItems.slice(0, 10);
  const rankingMax = Math.max(
    0,
    ...visibleItems.map((item) => item[metric] ?? 0),
  );

  const handleDimensionChange = (next: RankingDimension) => {
    setDimension(next);
    setExpandedKey(null);
    setShowAll(false);
    setQuery("");
  };

  return (
    <div className="flex h-full min-w-0 flex-col rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 sm:px-4">
        <div className="flex items-center gap-1.5">
          <ListOrdered className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">维度排行</h2>
          <HelpTooltip label="查看客户与机型排行说明">
            按客户或机型分别汇总有效报修、换件数量和实际出货量，再计算报修率或换件率。支持按比率或绝对数量排序，出货数量为 0 时比率显示“—”。机型直接使用 SCS 主机型号字段，未返回或冲突的归为“未匹配机型”；客户优先使用 KK 出货明细的 NAME_ZU。报修和换件按销售订单号关联唯一的客户名称，缺少时依次使用申报客户、订单关联名称或客户 ID。
          </HelpTooltip>
          {!loading && sourceItems.length > 0 && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-slate-500">
              {num(sourceItems.length)}
            </span>
          )}
        </div>
        <div
          role="group"
          aria-label="排行维度"
          className="inline-flex overflow-hidden rounded-md border border-slate-200 bg-slate-50 p-0.5"
        >
          <button
            type="button"
            aria-pressed={dimension === "customer"}
            onClick={() => handleDimensionChange("customer")}
            className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
              dimension === "customer"
                ? "bg-slate-900 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            客户
          </button>
          <button
            type="button"
            aria-pressed={dimension === "model"}
            onClick={() => handleDimensionChange("model")}
            className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
              dimension === "model"
                ? "bg-slate-900 text-white shadow-xs"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            机型
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 sm:px-4">
        <div
          role="group"
          aria-label="排行指标"
          className="inline-flex overflow-hidden rounded-md border border-slate-200 bg-white text-xs"
        >
          {RANKING_METRIC_OPTIONS.map((option, idx) => {
            const active = metric === option.key;
            const activeClass =
              option.tone === "sky"
                ? "bg-blue-700 text-white"
                : "bg-emerald-700 text-white";
            return (
              <button
                key={option.key}
                type="button"
                aria-pressed={active}
                onClick={() => setMetric(option.key)}
                className={`px-2 py-1 font-medium transition-colors ${
                  idx > 0 ? "border-l border-slate-200" : ""
                } ${active ? activeClass : "text-slate-600 hover:bg-slate-50"}`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {sourceItems.length > 5 && (
          <div className="relative min-w-[120px] flex-1 sm:max-w-[168px]">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={dimension === "customer" ? "搜索排行客户" : "搜索排行机型"}
              placeholder={dimension === "customer" ? "筛选客户…" : "筛选机型…"}
              className="h-7 w-full rounded-md border border-slate-200 bg-white pl-7 pr-6 text-xs text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="清空排行搜索"
                onClick={() => setQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="max-h-[276px] flex-1 overflow-y-auto" aria-busy={loading}>
        {!loading &&
          visibleItems.map((item, index) => {
            const label = item.key || "未填写";
            const expanded = expandedKey === item.key;
            const detailFilters =
              dimension === "customer"
                ? { ...filters, customer: "", customers: [item.key] }
                : { ...filters, model: "", models: [item.key] };
            const barWidth =
              rankingMax > 0
                ? Math.max(0, ((item[metric] ?? 0) / rankingMax) * 100)
                : 0;
            const isTop3 = index < 3 && !trimmedQuery;

            return (
              <div
                key={item.key}
                className="border-b border-slate-100 text-xs last:border-0"
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-label={`${label} ${expanded ? "收起" : "查看"}详情`}
                  onClick={() => setExpandedKey(expanded ? null : item.key)}
                  className={`block w-full px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-emerald-600 sm:px-4 ${
                    expanded ? "bg-slate-50" : "hover:bg-slate-50/80"
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <span
                      className={`inline-flex h-5 w-6 shrink-0 items-center justify-center rounded font-mono text-[11px] font-semibold tabular-nums ${
                        isTop3
                          ? isSky
                            ? "bg-blue-50 text-blue-700"
                            : "bg-emerald-50 text-emerald-700"
                          : "text-slate-400"
                      }`}
                    >
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate font-medium text-slate-800"
                      title={label}
                    >
                      {label}
                    </span>
                    <span
                      className={`shrink-0 font-mono font-semibold tabular-nums ${
                        isSky ? "text-blue-700" : "text-emerald-700"
                      }`}
                    >
                      {metricConfig.isRate
                        ? rate(item[metric] as number | null)
                        : num(item[metric] as number)}
                    </span>
                    <ChevronDown
                      aria-hidden="true"
                      className={`size-3.5 shrink-0 text-slate-400 transition-transform ${
                        expanded ? "rotate-180" : ""
                      }`}
                    />
                  </span>
                  <span className="ml-8 mt-1.5 flex items-center gap-2.5">
                    <span
                      className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100"
                      aria-hidden="true"
                    >
                      <span
                        className={`block h-full rounded-full transition-all ${
                          isSky ? "bg-blue-600" : "bg-emerald-600"
                        }`}
                        style={{ width: `${barWidth}%` }}
                      />
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-slate-500">
                      <span>
                        {isSky
                          ? `换件 ${num(item.replacementCount)}`
                          : `报修 ${num(item.repairCount)}`}
                      </span>
                      <span className="text-slate-300">/</span>
                      <span>出货 {num(item.shippedCount)}</span>
                    </span>
                  </span>
                </button>
                {expanded && (
                  <div className="space-y-2.5 border-t border-slate-100 bg-slate-50 px-4 py-3">
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-slate-600">
                      <div>
                        <dt className="text-[11px] text-slate-500">问题批次数量</dt>
                        <dd className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900">
                          {num(item.repairCount)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-500">报修率</dt>
                        <dd className="mt-0.5 font-mono font-semibold tabular-nums text-emerald-700">
                          {rate(item.repairRate)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-500">换件不良数量</dt>
                        <dd className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900">
                          {num(item.replacementCount)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-slate-500">换件率</dt>
                        <dd className="mt-0.5 font-mono font-semibold tabular-nums text-blue-700">
                          {rate(item.replacementRate)}
                        </dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
                      <div className="flex flex-wrap gap-x-3 gap-y-1">
                        <Link
                          className="font-medium text-blue-700 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(detailFilters)}`}
                        >
                          报修明细 <ArrowRight className="inline size-3" />
                        </Link>
                        <Link
                          className="font-medium text-blue-700 hover:underline"
                          to={`/doa/repairs?${doaApi.buildQuery(detailFilters, { replacementOnly: "true" })}`}
                        >
                          换件明细 <ArrowRight className="inline size-3" />
                        </Link>
                      </div>
                      {item.key && (
                        <button
                          type="button"
                          onClick={() => onQuickFilter(dimension, item.key)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
                        >
                          <Filter className="size-3" aria-hidden="true" />
                          仅看此{dimension === "customer" ? "客户" : "机型"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        {loading ? (
          <p className="px-3 py-12 text-center text-sm text-slate-500">加载中…</p>
        ) : (
          !visibleItems.length && (
            <p className="px-3 py-12 text-center text-sm text-slate-500">
              {trimmedQuery ? "未找到匹配项" : "暂无数据"}
            </p>
          )
        )}
      </div>

      {!loading && !trimmedQuery && sortedItems.length > 10 && (
        <div className="border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 text-center sm:px-4">
          <button
            type="button"
            onClick={() => setShowAll((value) => !value)}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            {showAll ? "收起至前 10 项" : `查看全部 ${num(sortedItems.length)} 项`}
          </button>
        </div>
      )}
    </div>
  );
}

function PartTypeTooltip({
  active,
  payload,
  total,
}: {
  active?: boolean;
  payload?: Array<{ payload?: { name: string; value: number; color: string } }>;
  total: number;
}) {
  if (!active || !payload?.length) return null;
  const slice = payload[0]?.payload;
  if (!slice) return null;

  return (
    <div
      className="min-w-[140px] max-w-[240px] rounded-lg border px-2.5 py-2 text-xs shadow-lg"
      style={{
        backgroundColor: "var(--chart-tooltip-background)",
        borderColor: "var(--chart-tooltip-border)",
        color: "var(--chart-tooltip-text)",
      }}
    >
      <div className="flex items-start gap-1.5 font-medium leading-snug">
        <span
          className="mt-1 size-2 shrink-0 rounded-full"
          style={{ backgroundColor: slice.color }}
        />
        <span className="break-all">{slice.name}</span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-3 pl-3.5 font-mono tabular-nums">
        <span className="font-semibold">{num(slice.value)} 条</span>
        <span className="text-slate-500">{pct(slice.value, total)}</span>
      </div>
    </div>
  );
}

function DoaRemovedPartTypesCard({
  items,
  loading,
}: {
  items: DoaPartCount[];
  loading: boolean;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const { total, maxCount, top3Share, rows, pieData, colorMap } = useMemo(() => {
    const sum = items.reduce((acc, item) => acc + item.count, 0);
    const max = Math.max(0, ...items.map((item) => item.count));
    const top3Count = items.slice(0, 3).reduce((acc, item) => acc + item.count, 0);

    const colors = new Map<string, string>();
    const topSlices = items.slice(0, PART_TYPE_PALETTE.length).map((item, idx) => {
      const color = PART_TYPE_PALETTE[idx];
      colors.set(item.key, color);
      return { name: item.key, value: item.count, color };
    });

    const remainderCount = items
      .slice(PART_TYPE_PALETTE.length)
      .reduce((acc, item) => acc + item.count, 0);

    const slices =
      remainderCount > 0
        ? [...topSlices, { name: "其他", value: remainderCount, color: OTHER_SLICE_COLOR }]
        : topSlices;

    let running = 0;
    const enriched = items.map((item) => {
      running += item.count;
      return {
        ...item,
        share: sum > 0 ? (item.count / sum) * 100 : 0,
        cumulativeShare: sum > 0 ? (running / sum) * 100 : 0,
        color: colors.get(item.key) ?? OTHER_SLICE_COLOR,
      };
    });

    return {
      total: sum,
      maxCount: max,
      top3Share: sum > 0 ? (top3Count / sum) * 100 : 0,
      rows: enriched,
      pieData: slices,
      colorMap: colors,
    };
  }, [items]);

  const activeRow = hoveredKey
    ? rows.find((item) => item.key === hoveredKey) ?? null
    : null;
  const activeOther =
    hoveredKey === "其他"
      ? pieData.find((slice) => slice.name === "其他") ?? null
      : null;

  return (
    <article className="flex min-w-0 flex-col rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 sm:px-4">
        <div className="flex items-center gap-1.5">
          <Layers className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">换下部件类型分布</h2>
          <HelpTooltip label="查看换下部件类型统计口径">
            按当前 DOA 日期、客户和机型筛选关联的 SCS 服务单，统计未撤销“换下”记录中的备件名称；空名称归为“未填写”。每条换下记录计一次。
          </HelpTooltip>
        </div>
        <div className="flex items-center gap-2 text-xs tabular-nums">
          {!loading && items.length >= 3 && (
            <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-emerald-700">
              Top 3 占 {top3Share.toFixed(1)}%
            </span>
          )}
          <span className="font-mono text-slate-500">
            {num(total)} 条 · {num(items.length)} 类
          </span>
        </div>
      </div>

      <div className="flex-1">
        {loading ? (
          <p className="py-16 text-center text-sm text-slate-500">加载中…</p>
        ) : !rows.length ? (
          <p className="py-16 text-center text-sm text-slate-500">暂无换下记录</p>
        ) : (
          <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-[176px_minmax(0,1fr)] sm:divide-x sm:divide-y-0">
            <div className="flex flex-col items-center justify-center px-3 py-4">
              <div
                className="relative h-[160px] w-[160px]"
                role="img"
                aria-label="换下部件类型占比环形图"
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 flex flex-col items-center justify-center px-4 text-center"
                >
                  {activeRow ? (
                    <>
                      <span className="font-mono text-lg font-semibold leading-tight tabular-nums text-slate-900">
                        {activeRow.share.toFixed(1)}%
                      </span>
                      <span className="mt-0.5 max-w-[82px] truncate text-[11px] text-slate-500">
                        {activeRow.key}
                      </span>
                    </>
                  ) : activeOther ? (
                    <>
                      <span className="font-mono text-lg font-semibold leading-tight tabular-nums text-slate-900">
                        {pct(activeOther.value, total)}
                      </span>
                      <span className="mt-0.5 text-[11px] text-slate-500">其他</span>
                    </>
                  ) : (
                    <>
                      <span className="font-mono text-lg font-semibold leading-tight tabular-nums text-slate-900">
                        {num(total)}
                      </span>
                      <span className="mt-0.5 text-[11px] text-slate-500">
                        换下总计
                      </span>
                    </>
                  )}
                </div>
                <div className="relative z-10 h-full w-full">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <PieChart>
                      <Pie
                        data={pieData}
                        dataKey="value"
                        nameKey="name"
                        cx="50%"
                        cy="50%"
                        innerRadius={48}
                        outerRadius={70}
                        paddingAngle={pieData.length > 1 ? 1.5 : 0}
                        isAnimationActive={false}
                        onMouseEnter={(_, idx) =>
                          setHoveredKey(pieData[idx]?.name ?? null)
                        }
                        onMouseLeave={() => setHoveredKey(null)}
                      >
                        {pieData.map((slice) => {
                          const isDimmed =
                            hoveredKey != null &&
                            hoveredKey !== slice.name &&
                            !(
                              slice.name === "其他" &&
                              !colorMap.has(hoveredKey) &&
                              hoveredKey !== "其他"
                            );
                          return (
                            <Cell
                              key={slice.name}
                              fill={slice.color}
                              fillOpacity={isDimmed ? 0.3 : 1}
                              stroke="none"
                            />
                          );
                        })}
                      </Pie>
                      <Tooltip
                        allowEscapeViewBox={{ x: true, y: true }}
                        wrapperStyle={{ zIndex: 30, pointerEvents: "none" }}
                        content={<PartTypeTooltip total={total} />}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>

            <div className="min-w-0">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_46px] items-center gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 text-[11px] font-medium text-slate-500 sm:px-4">
                <span>部件类型</span>
                <span className="text-right">数量 / 占比</span>
                <span className="text-right">累计</span>
              </div>
              <div className="max-h-[276px] divide-y divide-slate-100 overflow-y-auto">
                {rows.map((item) => {
                  const isHighlighted =
                    hoveredKey === item.key ||
                    (hoveredKey === "其他" && !colorMap.has(item.key));
                  return (
                    <div
                      key={item.key}
                      onMouseEnter={() => setHoveredKey(item.key)}
                      onMouseLeave={() => setHoveredKey(null)}
                      className={`px-3 py-2 transition-colors sm:px-4 ${
                        isHighlighted ? "bg-slate-50" : "hover:bg-slate-50/70"
                      }`}
                    >
                      <div className="grid grid-cols-[minmax(0,1fr)_auto_46px] items-center gap-2 text-xs">
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: item.color }}
                            aria-hidden="true"
                          />
                          <span
                            className="min-w-0 flex-1 truncate font-medium text-slate-800"
                            title={item.key}
                          >
                            {item.key}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-slate-700">
                          <span className="font-semibold">{num(item.count)} 条</span>
                          <span className="ml-1.5 text-slate-500">
                            {item.share.toFixed(1)}%
                          </span>
                        </span>
                        <span className="text-right font-mono text-[11px] tabular-nums text-slate-400">
                          {item.cumulativeShare.toFixed(0)}%
                        </span>
                      </div>
                      <div
                        className="ml-4 mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100"
                        aria-hidden="true"
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${maxCount ? (item.count / maxCount) * 100 : 0}%`,
                            backgroundColor: item.color,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}

function DoaRemovedPartNumbersCard({
  items,
  loading,
}: {
  items: DoaPartCount[];
  loading: boolean;
}) {
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const total = useMemo(
    () => items.reduce((acc, item) => acc + item.count, 0),
    [items],
  );
  const maxCount = Math.max(0, ...items.map((item) => item.count));
  const trimmedQuery = query.trim().toLowerCase();

  const indexedItems = useMemo(
    () =>
      items.map((item, idx) => ({
        ...item,
        rank: idx + 1,
        share: total > 0 ? (item.count / total) * 100 : 0,
      })),
    [items, total],
  );

  const filteredItems = useMemo(() => {
    if (!trimmedQuery) return indexedItems;
    return indexedItems.filter((item) =>
      item.key.toLowerCase().includes(trimmedQuery),
    );
  }, [indexedItems, trimmedQuery]);

  const visibleItems =
    trimmedQuery || showAll ? filteredItems : filteredItems.slice(0, 20);
  const top1Share = indexedItems[0]?.share ?? 0;

  const copyPn = async (key: string) => {
    try {
      await navigator.clipboard?.writeText(key);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 1500);
    } catch {
      // Ignore clipboard permission failures cleanly
    }
  };

  return (
    <article className="flex min-w-0 flex-col rounded-lg border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 sm:px-4">
        <div className="flex items-center gap-1.5">
          <Cpu className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">换下部件 PN 排名</h2>
          <HelpTooltip label="查看换下部件 PN 统计口径">
            按当前 DOA 日期、客户和机型筛选关联的 SCS 服务单，统计未撤销“换下”记录中的 PN；空 PN 归为“未填写”。每条换下记录计一次。
          </HelpTooltip>
        </div>
        <div className="flex items-center gap-2 text-xs tabular-nums">
          {!loading && indexedItems.length > 1 && (
            <span className="rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-700">
              Top 1 占 {top1Share.toFixed(1)}%
            </span>
          )}
          <span className="font-mono text-slate-500">
            {num(total)} 条 · {num(items.length)} 项
          </span>
        </div>
      </div>

      {!loading && items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-1.5 sm:px-4">
          <div className="relative min-w-[160px] flex-1 sm:max-w-[260px]">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索换下部件 PN"
              placeholder="搜索 PN 编号…"
              className="h-7 w-full rounded-md border border-slate-200 bg-white pl-7 pr-6 font-mono text-xs text-slate-800 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="清空 PN 搜索"
                onClick={() => setQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <span className="font-mono text-[11px] tabular-nums text-slate-500">
            {trimmedQuery
              ? `命中 ${num(filteredItems.length)} / ${num(items.length)} 项`
              : `展示前 ${num(visibleItems.length)} / ${num(items.length)} 项`}
          </span>
        </div>
      )}

      <div className="max-h-[268px] flex-1 divide-y divide-slate-100 overflow-y-auto">
        {loading ? (
          <p className="py-16 text-center text-sm text-slate-500">加载中…</p>
        ) : !items.length ? (
          <p className="py-16 text-center text-sm text-slate-500">暂无换下记录</p>
        ) : !visibleItems.length ? (
          <p className="py-16 text-center text-sm text-slate-500">未找到匹配的 PN</p>
        ) : (
          visibleItems.map((item) => {
            const isTop3 = item.rank <= 3;
            const isCopied = copiedKey === item.key;
            return (
              <div
                key={item.key}
                className="group px-3 py-2 transition-colors hover:bg-slate-50/80 sm:px-4"
              >
                <div className="flex items-center gap-2 text-xs">
                  <span
                    className={`inline-flex h-5 w-6 shrink-0 items-center justify-center rounded font-mono text-[11px] font-semibold tabular-nums ${
                      isTop3
                        ? "bg-blue-50 text-blue-700"
                        : "text-slate-400"
                    }`}
                  >
                    {String(item.rank).padStart(2, "0")}
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-mono font-medium text-slate-800"
                    title={item.key}
                  >
                    {item.key}
                  </span>
                  {item.key !== "未填写" && (
                    <button
                      type="button"
                      onClick={() => void copyPn(item.key)}
                      aria-label={`复制 PN ${item.key}`}
                      title={isCopied ? "已复制" : "复制 PN"}
                      className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] transition-opacity ${
                        isCopied
                          ? "bg-emerald-50 font-medium text-emerald-700 opacity-100"
                          : "text-slate-400 opacity-0 hover:bg-slate-100 hover:text-slate-700 focus-visible:opacity-100 group-hover:opacity-100"
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="size-3" aria-hidden="true" />
                          已复制
                        </>
                      ) : (
                        <Copy className="size-3" aria-hidden="true" />
                      )}
                    </button>
                  )}
                  <span className="shrink-0 font-mono tabular-nums text-slate-700">
                    <span className="font-semibold">{num(item.count)} 条</span>
                    <span className="ml-1.5 text-slate-500">
                      {item.share.toFixed(1)}%
                    </span>
                  </span>
                </div>
                <div
                  className="ml-8 mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100"
                  aria-hidden="true"
                >
                  <div
                    className="h-full rounded-full bg-blue-600 transition-all"
                    style={{
                      width: `${maxCount ? (item.count / maxCount) * 100 : 0}%`,
                    }}
                  />
                </div>
              </div>
            );
          })
        )}
      </div>

      {!loading && !trimmedQuery && filteredItems.length > 20 && (
        <div className="border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 text-center sm:px-4">
          <button
            type="button"
            onClick={() => setShowAll((value) => !value)}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            {showAll
              ? "收起至前 20 项"
              : `显示全部 ${num(filteredItems.length)} 项`}
          </button>
        </div>
      )}
    </article>
  );
}

export function DoaReportSection({
  data,
  filters,
  loading,
  onQuickFilter,
}: DoaReportSectionProps) {
  return (
    <div className="space-y-3">
      <section
        aria-label="趋势与维度排行"
        className="grid gap-3 lg:grid-cols-12"
      >
        <div className="min-w-0 lg:col-span-7 xl:col-span-8">
          <DoaTrendCard
            trend={data?.trend ?? []}
            summaryRepairRate={data?.summary.repairRate ?? null}
            summaryReplacementRate={data?.summary.replacementRate ?? null}
            loading={loading}
          />
        </div>
        <div className="min-w-0 lg:col-span-5 xl:col-span-4">
          <DoaRankingCard
            byCustomer={data?.byCustomer ?? []}
            byModel={data?.byModel ?? []}
            filters={filters}
            loading={loading}
            onQuickFilter={onQuickFilter}
          />
        </div>
      </section>

      <section
        aria-label="换下部件统计"
        className="grid gap-3 lg:grid-cols-2"
      >
        <DoaRemovedPartTypesCard
          items={data?.removedPartTypes ?? []}
          loading={loading}
        />
        <DoaRemovedPartNumbersCard
          items={data?.removedPartNumbers ?? []}
          loading={loading}
        />
      </section>
    </div>
  );
}
