"""MFR aggregation from qualifying SCS replacement records."""

from __future__ import annotations

import asyncio
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Any

from app.schemas.mfr import (
    MFRDailyTrendItem,
    MFRDashboardResponse,
    MFRFaultDetail,
    MFRFilters,
    MFRSummary,
    MFRTrendItem,
)
from app.services.async_ttl_cache import AsyncTTLCache
from app.services.data_gateway_client import data_gateway
from app.services.scs_gateway import scs_gateway

_SOURCE_TTL_SECONDS = 30.0
_WARRANTY_MONTHS = 36
_CHANGE_ROWS = AsyncTTLCache(max_entries=12, copy_values=False)
_KK_COUNTS = AsyncTTLCache(max_entries=16, copy_values=False)


def _month_index(day: date) -> int:
    return (day.year - 1) * 12 + day.month - 1


def _change_date(value: Any) -> date | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date()
    except ValueError:
        pass
    try:
        return date.fromisoformat(text[:10].replace("/", "-"))
    except ValueError:
        return None


async def _changes(start: date, end: date) -> list[dict[str, Any]]:
    async def load():
        return await scs_gateway.all(
            "SCS_CHANGE",
            changeType="换下",
            company5000="true",
            **{"from": start.isoformat(), "to": end.isoformat()},
        )

    return await _CHANGE_ROWS.get_or_set((start, end), load, ttl_seconds=_SOURCE_TTL_SECONDS)


async def _shipments_by_month(end: date) -> Counter[int]:
    shipments = await _KK_COUNTS.get_or_set(
        end,
        lambda: data_gateway.kk_cumulative_deliveries(date_to=end),
        ttl_seconds=_SOURCE_TTL_SECONDS,
    )
    counts: Counter[int] = Counter()
    for _, period, count in shipments:
        year, month = map(int, period.split("-"))
        counts[_month_index(date(year, month, 1))] += count
    return counts


async def build_mfr_dashboard_data(filters: MFRFilters) -> MFRDashboardResponse:
    try:
        start = date.fromisoformat(filters.dateFrom)
        end = date.fromisoformat(filters.dateTo)
    except ValueError as exc:
        raise ValueError("dateFrom/dateTo 必须是有效的 YYYY-MM-DD 日期范围") from exc
    if start > end:
        raise ValueError("dateFrom/dateTo 必须是有效的 YYYY-MM-DD 日期范围")

    changes, shipped_by_month = await asyncio.gather(
        _changes(start, end), _shipments_by_month(end)
    )
    faults_by_month: Counter[str] = Counter()
    daily_faults: Counter[date] = Counter()
    fault_details: list[MFRFaultDetail] = []

    for change in changes:
        if (
            change["is_revoked"]
            or change["change_type"] != "换下"
            or not change["is_5000_company"]
        ):
            continue
        fault_date = _change_date(change["create_at"])
        if fault_date is None or not start <= fault_date <= end:
            continue

        month = fault_date.strftime("%Y-%m")
        machine_sn = str(change.get("part_sn") or "").strip()
        faults_by_month[month] += 1
        daily_faults[fault_date] += 1
        fault_details.append(
            MFRFaultDetail(
                deviceSn=machine_sn,
                faultDate=fault_date.isoformat(),
                serviceOrder=str(change.get("service_order") or ""),
                changeId=str(change.get("id") or ""),
                changeType=str(change.get("change_type") or ""),
                occurredAt=str(change.get("create_at") or ""),
                partNumber=str(change.get("part_number") or ""),
                partName=str(change.get("part_name") or ""),
                customer=str(change.get("customer") or ""),
            )
        )

    fault_details.sort(key=lambda row: (row.faultDate, row.occurredAt, row.changeId))
    fault_count = sum(faults_by_month.values())

    def rate(faults: int, denominator: float) -> float | None:
        return round(faults * 100 / denominator, 2) if denominator else None

    year, month = start.year, start.month
    trend: list[MFRTrendItem] = []
    fleet = 0
    while (year, month) <= (end.year, end.month):
        period = f"{year:04d}-{month:02d}"
        month_index = _month_index(date(year, month, 1))
        fleet = sum(
            shipped_by_month[index]
            for index in range(month_index - _WARRANTY_MONTHS + 1, month_index + 1)
        )
        trend.append(
            MFRTrendItem(
                period=period,
                key=period,
                faultCount=faults_by_month[period],
                fleetCount=fleet,
                mfrRate=rate(faults_by_month[period], fleet),
            )
        )
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)

    fleet_months = sum(item.fleetCount or 0 for item in trend)
    daily = (
        [
            MFRDailyTrendItem(
                period=(start + timedelta(days=offset)).isoformat(),
                faultCount=daily_faults[start + timedelta(days=offset)],
            )
            for offset in range((end - start).days + 1)
        ]
        if len(trend) == 1
        else []
    )
    return MFRDashboardResponse(
        filters=filters,
        summary=MFRSummary(
            faultCount=fault_count,
            fleetCount=fleet,
            denominatorSource="kk_sales_order_deliveries",
            shipmentDeviceCount=round(fleet),
            mfrRate=rate(fault_count, fleet_months),
        ),
        trend=trend,
        dailyTrend=daily,
        faultDetails=fault_details,
    )
