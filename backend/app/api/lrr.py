"""LRR endpoints: gateway loading, pure aggregation, and cache orchestration."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from contextlib import suppress
from dataclasses import replace
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from time import perf_counter
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from app.auth_permissions import dashboard_dependency
from app.base_access import current_base_permissions
from app.core.logger import audit_log, log_info
from app.schemas.lrr import (
    LRRData,
    LRRExportResponse,
    LRRFaultDetail,
    LRRFaultDetailsResponse,
    LRRFilteredOrder,
    LRRFilteredOrdersResponse,
    LRRJoinDiagnostics,
    LRRListResponse,
    LRRMaterialRank,
    LRROptions,
    LRRSummary,
    LRRTrendPoint,
    LRRUsageByOrder,
    LRRUsageDetailsResponse,
)
from app.services import advanced_filters, lrr_gateway
from app.services.lrr_list_cache import LRRListQuery, lrr_list_cache
from app.services.lrr_normalization import (
    compact_date,
    month_from_date,
    normalize_material_number,
    normalize_production_order,
    normalize_sales_order,
)
from app.services.pn_order_filter import is_excluded_order, reversed_orders
from app.services.rty_shared import REPAIR_DISPLAY_FIELDS, normalize_order

router = APIRouter(dependencies=[Depends(dashboard_dependency("lrr"))])
LRR_SOURCE_FAULT_FIELDS = REPAIR_DISPLAY_FIELDS
MAX_LRR_DATE_RANGE_DAYS = 366
MAX_LRR_UNFILTERED_MONTHS = 2
MAX_LRR_EXPORT_ROWS = 50_000
LRR_SCOPE_FILTER_MESSAGE = "查询周期超过 2 个月，请至少增加物料号、机型、基地、客户 ID、SN 或订单筛选条件"
LRR_BOM_SCOPE_MESSAGE = "LRR 查询必须包含计划日期范围或物料 PN，未限定范围的查询已禁用"


def _today_in_china() -> str:
    return datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()


def _validate_lrr_date_range(
    start: str | None,
    end: str | None,
    label: str,
    *,
    require_scope_filter: bool = False,
) -> None:
    if not start and not end:
        return
    try:
        start_date = date.fromisoformat(start) if start else None
        end_date = date.fromisoformat(end) if end else None
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "INVALID_QUERY",
                "error": f"{label}必须使用 YYYY-MM-DD 格式",
                "message": f"{label}必须使用 YYYY-MM-DD 格式",
                "retryable": False,
            },
        ) from exc

    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "INVALID_QUERY",
                "error": f"{label}起始日期不能晚于结束日期",
                "message": f"{label}起始日期不能晚于结束日期",
                "retryable": False,
            },
        )
    if (
        require_scope_filter
        and start_date
        and end_date
        and (end_date.year - start_date.year) * 12 + end_date.month - start_date.month + 1
        > MAX_LRR_UNFILTERED_MONTHS
    ):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "QUERY_TOO_LARGE",
                "error": LRR_SCOPE_FILTER_MESSAGE,
                "message": LRR_SCOPE_FILTER_MESSAGE,
                "retryable": False,
            },
        )
    if start_date and end_date and (end_date - start_date).days + 1 > MAX_LRR_DATE_RANGE_DAYS:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "QUERY_TOO_LARGE",
                "error": f"{label}查询范围不能超过 {MAX_LRR_DATE_RANGE_DAYS} 天，请缩小范围",
                "message": f"{label}查询范围不能超过 {MAX_LRR_DATE_RANGE_DAYS} 天，请缩小范围",
                "retryable": False,
            },
        )


def _has_lrr_scope_filter(
    material_number: str | None,
    product_models: list[str] | None,
    bases: list[str] | None,
    customer_ids: list[str] | None,
    *order_filters: list[str] | None,
) -> bool:
    return any(
        (
            str(material_number or "").strip(),
            any(str(value).strip() for value in product_models or []),
            any(str(value).strip() for value in bases or []),
            any(str(value or "").strip() for value in customer_ids or []),
            any(advanced_filters.values(values) for values in order_filters),
        )
    )


def _has_bounded_bom_scope(
    material_number: str | None,
    planned_date_from: str | None,
    planned_date_to: str | None,
) -> bool:
    """Require a predicate that the BOM source can apply before reading rows."""
    return any(
        str(value or "").strip()
        for value in (material_number, planned_date_from, planned_date_to)
    )


def _require_bounded_bom_scope(
    material_number: str | None,
    planned_date_from: str | None,
    planned_date_to: str | None,
) -> None:
    if _has_bounded_bom_scope(material_number, planned_date_from, planned_date_to):
        return
    raise HTTPException(
        status_code=422,
        detail={
            "code": "QUERY_TOO_LARGE",
            "error": LRR_BOM_SCOPE_MESSAGE,
            "message": LRR_BOM_SCOPE_MESSAGE,
            "retryable": False,
        },
    )


def _quantity(value: Any) -> Decimal:
    try:
        return Decimal(str(value or 0).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return Decimal(0)


def _optional_quantity(value: Any) -> float | None:
    if value is None or not str(value).strip():
        return None
    try:
        quantity = Decimal(str(value).replace(",", "").strip())
    except (InvalidOperation, ValueError):
        return None
    return float(quantity) if quantity.is_finite() else None


def _normalized_description(value: Any) -> str:
    return " ".join(str(value or "").split()).casefold()


def aggregate_lrr(
    bom_rows: list[dict[str, Any]],
    fault_rows: list[dict[str, Any]],
    *,
    include_details: bool = True,
    include_source_fields: bool = False,
    diagnostics: LRRJoinDiagnostics | None = None,
) -> tuple[list[LRRData], list[LRRFaultDetail]]:
    groups: dict[str, dict[str, Any]] = {}
    order_models: dict[str, set[str]] = defaultdict(set)
    sales_models: dict[str, set[str]] = defaultdict(set)
    for bom in bom_rows:
        model = str(bom.get("_product_model") or "").strip()
        if model:
            order_models[normalize_production_order(bom.get("AUFNR_1"))].add(model)
            sales_models[normalize_sales_order(bom.get("VBELN_EX"))].add(model)
        material = str(bom.get("MATNR") or "").strip()
        month = month_from_date(bom.get("GSTRS"))
        if not material or not month:
            continue
        group = groups.setdefault(
            f"{material}:{month}",
            {
                "material": material,
                "month": month,
                "description": str(bom.get("MAKTX") or "").strip(),
                "match_description": str(
                    bom.get("_match_description", bom.get("MAKTX")) or ""
                ).strip(),
                "quantity_261": Decimal(0),
                "quantity_262": Decimal(0),
                "legacy_quantity": Decimal(0),
                "has_movement_type": False,
                "orders": set(),
                "sales": set(),
            },
        )
        movement_type = str(bom.get("BWART") or "").strip().upper()
        quantity = _quantity(bom.get("MENGE_A"))
        if movement_type:
            group["has_movement_type"] = True
            if movement_type == "261":
                group["quantity_261"] += quantity
            elif movement_type == "262":
                group["quantity_262"] += quantity
        else:
            group["legacy_quantity"] += quantity
        if order := normalize_production_order(bom.get("AUFNR_1")):
            group["orders"].add(order)
        if sale := normalize_sales_order(bom.get("VBELN_EX")):
            group["sales"].add(sale)

    for group in groups.values():
        # Older gateway projections may omit BWART entirely. Keep their
        # historical quantity behavior until the source exposes the field.
        group["quantity"] = (
            group["quantity_261"] - group["quantity_262"]
            if group["has_movement_type"]
            else group["legacy_quantity"]
        )
    active = {key: value for key, value in groups.items() if value["quantity"] > 0}
    by_order: dict[tuple[str, str], list[tuple[str, dict[str, Any]]]] = defaultdict(list)
    by_sales: dict[tuple[str, str], list[tuple[str, dict[str, Any]]]] = defaultdict(list)
    for key, group in active.items():
        month = group["month"].replace("-", "")
        for order in group["orders"]:
            by_order[(order, month)].append((key, group))
        for sales in group["sales"]:
            by_sales[(sales, month)].append((key, group))

    counts: dict[str, int] = defaultdict(int)
    details: list[LRRFaultDetail] = []
    for fault in fault_rows:
        order = normalize_production_order(fault.get("AUFNR"))
        sales = normalize_sales_order(fault.get("VBELN"))
        # Both material fields identify affected PNs. A set also prevents the
        # same PN in padded/unpadded form from counting twice for one repair.
        fault_materials = {
            normalize_material_number(value)
            for field in ("MATNR", "RECORD01REPAIRM")
            if (value := str(fault.get(field) or "").strip())
        }
        # The LRR loaders project the current order date onto both inputs.
        fault_month = compact_date(fault.get("GSTRS"))[:6]
        # Production order is the precise ownership key. A sales order can
        # contain several production orders, so using it as an OR fallback
        # when AUFNR is present can attach a fault from another order.
        candidates = by_order[(order, fault_month)] if order else by_sales[(sales, fault_month)]
        if fault_materials:
            candidates = [
                (key, group)
                for key, group in candidates
                if normalize_material_number(group["material"]) in fault_materials
            ]
        else:
            fault_description = _normalized_description(fault.get("ZJXMC"))
            candidates = [
                (key, group)
                for key, group in candidates
                if group["match_description"]
                and _normalized_description(group["match_description"]) == fault_description
            ]

        # A repair without an exact material number is counted only when its
        # order, month and description resolve to one PN. This prevents a
        # shared description from inflating every matching material's LRR.
        if not candidates:
            if diagnostics is not None:
                diagnostics.faultMaterialUnmatched += 1
            continue
        if not fault_materials and len(candidates) > 1:
            if diagnostics is not None:
                diagnostics.faultMaterialAmbiguous += 1
            continue
        for key, group in candidates:
            counts[key] += int(fault.get("_fault_count", 1))
            if include_details:
                models = order_models.get(order, set()) if order else sales_models.get(sales, set())
                details.append(
                    LRRFaultDetail(
                        month=group["month"],
                        materialNumber=group["material"],
                        materialDescription=group["description"],
                        sn=str(fault.get("PCODE") or ""),
                        faultType=str(fault.get("ZNGWD") or ""),
                        faultDesc=str(fault.get("ZWXWD") or ""),
                        matchedModel=next(iter(models)) if len(models) == 1 else "",
                        salesOrder=str(fault.get("VBELN") or ""),
                        productionOrder=str(fault.get("AUFNR") or ""),
                        faultPhenomenon=str(fault.get("ZNGWD3") or ""),
                        repairAction=str(fault.get("ZWXWD3") or ""),
                        station=str(fault.get("ZNGGZ") or ""),
                        repairPerson=str(fault.get("U_FIX") or ""),
                        repairTime=str(fault.get("ZWXDT") or ""),
                        raw=(
                            {
                                field: fault[field]
                                for field in LRR_SOURCE_FAULT_FIELDS
                                if field in fault
                            }
                            if include_source_fields
                            else None
                        ),
                    ),
                )

    rows = [
        LRRData(
            id=key,
            month=group["month"],
            materialNumber=group["material"],
            materialDescription=group["description"],
            issuedQuantity=float(group["quantity"]),
            faultCount=counts[key],
            lrrRate=round(float(Decimal(counts[key]) / group["quantity"] * 100), 2),
        )
        for key, group in active.items()
    ]
    return rows, details


def _usage_by_order(
    bom_rows: list[dict[str, Any]], material_number: str, month: str
) -> LRRUsageDetailsResponse:
    """Split the LRR denominator by production order using its exact movement rules."""
    normalized_material = normalize_material_number(material_number)
    matching_rows = [
        row
        for row in bom_rows
        if normalize_material_number(row.get("MATNR")) == normalized_material
        and month_from_date(row.get("GSTRS")) == month
    ]
    has_movement_type = any(str(row.get("BWART") or "").strip() for row in matching_rows)
    groups: dict[tuple[str, str], dict[str, Any]] = {}
    total_issued = Decimal(0)
    total_returned = Decimal(0)

    for row in matching_rows:
        production_order = normalize_production_order(row.get("AUFNR_1"))
        sales_order = normalize_sales_order(row.get("VBELN_EX"))
        group_key = (production_order or "未关联生产订单", sales_order)
        group = groups.setdefault(
            group_key,
            {
                "production_order": production_order or "未关联生产订单",
                "sales_order": sales_order,
                "material_number": str(row.get("MATNR") or material_number).strip(),
                "material_description": str(row.get("MAKTX") or "").strip(),
                "product_model": str(row.get("_product_model") or "").strip(),
                "base": str(row.get("_base") or row.get("LGORT") or "").strip(),
                "planned_quantity": row.get("_planned_quantity"),
                "issued": Decimal(0),
                "returned": Decimal(0),
                "legacy": Decimal(0),
            },
        )
        if not group["material_description"] and row.get("MAKTX"):
            group["material_description"] = str(row["MAKTX"]).strip()
        quantity = _quantity(row.get("MENGE_A"))
        movement_type = str(row.get("BWART") or "").strip().upper()
        if movement_type == "261":
            group["issued"] += quantity
            total_issued += quantity
        elif movement_type == "262":
            group["returned"] += quantity
            total_returned += quantity
        elif not movement_type:
            group["legacy"] += quantity

    items: list[LRRUsageByOrder] = []
    for group in groups.values():
        issued = group["issued"] if has_movement_type else group["legacy"]
        returned = group["returned"] if has_movement_type else Decimal(0)
        items.append(
            LRRUsageByOrder(
                productionOrder=group["production_order"],
                salesOrder=group["sales_order"],
                materialNumber=group["material_number"],
                materialDescription=group["material_description"],
                productModel=group["product_model"],
                base=group["base"],
                plannedQuantity=_optional_quantity(group["planned_quantity"]),
                issuedQuantity=float(issued),
                returnedQuantity=float(returned),
                usageQuantity=float(issued - returned),
            )
        )
    items.sort(key=lambda item: (item.productionOrder, item.salesOrder))
    if not has_movement_type:
        total_issued = sum((_quantity(item.issuedQuantity) for item in items), Decimal(0))
        total_returned = Decimal(0)
    return LRRUsageDetailsResponse(
        items=items,
        total=len(items),
        issuedQuantity=float(total_issued),
        returnedQuantity=float(total_returned),
        usageQuantity=float(total_issued - total_returned),
        quantityMode="movement" if has_movement_type else "legacy",
    )


def _month_matches_date_range(month: str, date_from: str | None, date_to: str | None) -> bool:
    """Keep monthly rows whose month overlaps the selected NG date range."""
    if not date_from and not date_to:
        return True
    start_month = month_from_date(date_from) if date_from else ""
    end_month = month_from_date(date_to) if date_to else ""
    if date_from and not start_month or date_to and not end_month:
        return False
    return (not start_month or month >= start_month) and (not end_month or month <= end_month)


def _sorted_rows(rows: list[LRRData], query: LRRListQuery) -> list[LRRData]:
    rows = [
        row
        for row in rows
        if _month_matches_date_range(row.month, query.ng_date_from, query.ng_date_to)
    ]
    sort_field = (
        query.sort_by
        if query.sort_by in {"month", "materialNumber", "issuedQuantity", "faultCount", "lrrRate"}
        else "month"
    )
    rows = sorted(
        rows,
        key=lambda row: (getattr(row, sort_field) is None, getattr(row, sort_field) or 0),
        reverse=query.sort_dir == "desc",
    )
    return rows


def _summary(rows: list[LRRData], *, scope: str) -> LRRSummary:
    total_quantity = sum((_quantity(row.issuedQuantity) for row in rows), Decimal(0))
    known_faults = [row.faultCount for row in rows if row.faultCount is not None]
    total_faults = sum(known_faults) if len(known_faults) == len(rows) else None
    return LRRSummary(
        materialCount=len(rows),
        issuedQuantity=float(total_quantity),
        totalFaults=total_faults,
        overallLrr=round(total_faults / float(total_quantity) * 100, 2)
        if total_quantity and total_faults is not None
        else None,
        scope=scope,
    )


def _trend(rows: list[LRRData]) -> list[LRRTrendPoint]:
    buckets: dict[str, dict[str, Any]] = {}
    for row in rows:
        bucket = buckets.setdefault(
            row.month, {"quantity": Decimal(0), "faults": 0, "known": True}
        )
        bucket["quantity"] += _quantity(row.issuedQuantity)
        if row.faultCount is None:
            bucket["known"] = False
        else:
            bucket["faults"] += row.faultCount
    points: list[LRRTrendPoint] = []
    for month in sorted(buckets):
        bucket = buckets[month]
        quantity = float(bucket["quantity"])
        faults = bucket["faults"] if bucket["known"] else None
        points.append(
            LRRTrendPoint(
                month=month,
                issuedQuantity=quantity,
                faultCount=faults,
                lrrRate=round(faults / quantity * 100, 2) if faults is not None and quantity else None,
            )
        )
    return points


def _hotspots(rows: list[LRRData], limit: int = 8) -> list[LRRMaterialRank]:
    if any(row.faultCount is None for row in rows):
        return []
    groups: dict[str, dict[str, Any]] = {}
    for row in rows:
        group = groups.setdefault(
            row.materialNumber,
            {"description": "", "quantity": Decimal(0), "faults": 0},
        )
        if row.materialDescription:
            group["description"] = row.materialDescription
        group["quantity"] += _quantity(row.issuedQuantity)
        group["faults"] += row.faultCount or 0
    ranked = []
    for material, group in groups.items():
        quantity = float(group["quantity"])
        faults = int(group["faults"])
        if faults <= 0 or quantity <= 0:
            continue
        ranked.append(
            LRRMaterialRank(
                materialNumber=material,
                materialDescription=group["description"],
                issuedQuantity=quantity,
                faultCount=faults,
                lrrRate=round(faults / quantity * 100, 2),
            )
        )
    ranked.sort(key=lambda item: (-item.faultCount, -(item.lrrRate or 0), item.materialNumber))
    return ranked[:limit]


def _full_response(rows: list[LRRData], query: LRRListQuery) -> LRRListResponse:
    rows = _sorted_rows(rows, query)
    return LRRListResponse(
        items=rows,
        total=len(rows),
        page=1,
        limit=len(rows),
        has_more=False,
        summary=_summary(rows, scope="full"),
        trend=_trend(rows),
        hotspots=_hotspots(rows),
    )


def _paginate_response(response: LRRListResponse, query: LRRListQuery) -> LRRListResponse:
    start = (query.page - 1) * query.limit
    return response.model_copy(
        update={
            "items": response.items[start : start + query.limit],
            "page": query.page,
            "limit": query.limit,
            "has_more": start + query.limit < response.total,
        }
    )


def _response(rows: list[LRRData], query: LRRListQuery) -> LRRListResponse:
    return _paginate_response(_full_response(rows, query), query)


def _full_usage_response(usage_rows: list[LRRData], query: LRRListQuery) -> LRRListResponse:
    """Return the fast list projection without loading the fault collection."""
    sorted_usage = _sorted_rows(usage_rows, query)
    items = [
        row.model_copy(update={"faultCount": None, "lrrRate": None})
        for row in sorted_usage
    ]
    return LRRListResponse(
        items=items,
        total=len(sorted_usage),
        page=1,
        limit=len(items),
        has_more=False,
        summary=_summary(items, scope="usage"),
    )


def _usage_response(usage_rows: list[LRRData], query: LRRListQuery) -> LRRListResponse:
    response = _paginate_response(_full_usage_response(usage_rows, query), query)
    return response.model_copy(update={"summary": _summary(response.items, scope="usage")})


def _canonical_lrr_cache_query(query: LRRListQuery) -> LRRListQuery:
    # Cache the complete filtered result once; API pagination is applied after
    # the cache lookup so page 2 does not repeat the gateway aggregation.
    return replace(query, page=1, limit=0)


def _requires_full_fault_sort(query: LRRListQuery) -> bool:
    """Fault-derived sort keys require counts for every material/month row."""
    return query.sort_by in {"faultCount", "lrrRate"}


def _has_filter_criteria(query: LRRListQuery) -> bool:
    """Only calculate faults after the user has narrowed the LRR scope."""
    return any(
        value
        for value in (
            query.planned_date_from,
            query.planned_date_to,
            query.ng_date_from,
            query.ng_date_to,
            query.material_number,
            query.product_models,
            query.bases,
            query.product_model,
            query.base,
            query.customer_ids,
            query.order_types,
        )
    )


async def _load_filtered_bom(
    serial_numbers: tuple[str, ...],
    production_orders: tuple[str, ...],
    sales_orders: tuple[str, ...],
    *,
    planned_date_from: str | None,
    planned_date_to: str | None,
    **filters: Any,
) -> list[dict[str, Any]]:
    production = {normalize_order(value) for value in advanced_filters.values(production_orders)}
    if current_base_permissions() == ():
        return []
    sns = advanced_filters.values(serial_numbers)
    if sns:
        sn_orders = await advanced_filters.orders_for_sns(sns, "", "", fault_time_field="")
        production = production & sn_orders if production else sn_orders
        if not production:
            return []
    return await lrr_gateway.load_order_bom(
        production_order=",".join(sorted(production)) or None,
        sales_order=",".join(sorted(advanced_filters.values(sales_orders))) or None,
        planned_date_from=planned_date_from,
        planned_date_to=planned_date_to,
        **filters,
    )


def _filtered_order_reasons(row: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    if row.get("_order_missing"):
        reasons.append("销售订单表中未找到生产订单")
    status = str(row.get("_order_status") or "").strip()
    order_type = str(row.get("_order_type") or "").strip()
    if is_excluded_order(status, "", ""):
        reasons.append(f"订单状态：{status}")
    if is_excluded_order("", order_type, ""):
        reasons.append("订单类型：C001")
    return reasons


def _serialize_filtered_order(row: dict[str, Any], reasons: list[str]) -> LRRFilteredOrder:
    quantity = _quantity(row.get("MENGE_A"))
    return LRRFilteredOrder(
        id=str(row.get("_id") or row.get("id") or ""),
        productionOrder=str(row.get("AUFNR_1") or ""),
        salesOrder=str(row.get("VBELN_EX") or ""),
        materialNumber=str(row.get("MATNR") or ""),
        materialDescription=str(row.get("MAKTX") or ""),
        productModel=str(row.get("_product_model") or ""),
        base=str(row.get("_base") or row.get("LGORT") or ""),
        customerId=str(row.get("_customer_id") or ""),
        plannedDate=str(row.get("GSTRS") or ""),
        movementType=str(row.get("BWART") or ""),
        quantity=float(quantity) if quantity.is_finite() else None,
        orderStatus=str(row.get("_order_status") or ""),
        orderType=str(row.get("_order_type") or ""),
        reversalFlag=str(row.get("CXFLG") or ""),
        exclusionReasons=reasons,
    )


async def _load_snapshot(
    query: LRRListQuery, *, export_details: bool = False, month: str | None = None,
) -> tuple[LRRListResponse, list[LRRFaultDetail]]:
    started = perf_counter()
    diagnostics = LRRJoinDiagnostics()
    bom = await _load_filtered_bom(
        query.serial_numbers,
        query.production_orders,
        query.sales_orders,
        material_number=query.material_number,
        product_models=[*query.product_models, *([query.product_model] if query.product_model else [])],
        bases=[*query.bases, *([query.base] if query.base else [])],
        customer_ids=query.customer_ids,
        order_types=query.order_types,
        exclude_rty_orders=True,
        month=month,
        diagnostics=diagnostics,
        source_version=None if export_details else query.order_source_version or "",
        planned_date_from=query.planned_date_from,
        planned_date_to=query.planned_date_to,
    )
    details: list[LRRFaultDetail] = []
    if export_details or _has_filter_criteria(query) or _requires_full_fault_sort(query):
        faults = await lrr_gateway.load_order_faults(
            bom,
            diagnostics=diagnostics,
            serial_numbers=advanced_filters.values(query.serial_numbers),
            date_from=query.ng_date_from,
            date_to=query.ng_date_to,
            include_details=export_details,
        )
        rows, details = aggregate_lrr(
            bom, faults, include_details=export_details,
            include_source_fields=export_details, diagnostics=diagnostics,
        )
        if export_details and max(len(rows), len(details)) > MAX_LRR_EXPORT_ROWS:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "QUERY_TOO_LARGE",
                    "error": f"LRR 导出超过 {MAX_LRR_EXPORT_ROWS:,} 行，请缩小筛选范围",
                },
            )
        response = _full_response(rows, query)
        fault_scope = "full"
    else:
        # The unfiltered warm-cache path stays lightweight. Filtered queries
        # take the full branch above so the dashboard can show fault counts and
        # rates immediately after the user submits conditions.
        response = _full_usage_response(aggregate_lrr(bom, [], include_details=False)[0], query)
        fault_scope = "lazy"
    visible_groups = {(row.materialNumber, row.month) for row in response.items}
    planned_by_order: dict[str, float | None] = {}
    for row in bom:
        group = (str(row.get("MATNR") or "").strip(), month_from_date(row.get("GSTRS")))
        order = normalize_production_order(row.get("AUFNR_1"))
        if group in visible_groups and order and planned_by_order.get(order) is None:
            planned_by_order[order] = _optional_quantity(row.get("_planned_quantity"))
    quantities = [quantity for quantity in planned_by_order.values() if quantity is not None]
    if len(quantities) == len(planned_by_order):
        response.summary.machineQuantity = sum(quantities, 0.0)
    # The rich view may ignore a multi-material filter on older gateway
    # deployments and turn a small description lookup into another full scan.
    # Keep the fast list path bounded; detail/export requests can still use the
    # richer view when the user explicitly asks for fault data.
    missing = [row.materialNumber for row in response.items if not row.materialDescription]
    if missing and fault_scope == "full":
        descriptions = await lrr_gateway.material_descriptions(missing, require_gstrs=False)
        for row in response.items:
            if not row.materialDescription:
                row.materialDescription = descriptions.get(row.materialNumber, "")
    log_info(
        f"LRR gateway query={query.fingerprint[:12]} fault_scope={fault_scope} "
        f"bom_rows={len(bom)} total_ms={(perf_counter() - started) * 1000:.1f}"
    )
    response.joins = diagnostics
    return response, details


async def _load(query: LRRListQuery) -> LRRListResponse:
    response, _ = await _load_snapshot(query)
    return response


async def _wait_for_request_disconnect(request: Request) -> None:
    while not await request.is_disconnected():
        await asyncio.sleep(0.2)


async def _load_lrr_list_for_request(
    request: Request, query: LRRListQuery
) -> tuple[LRRListResponse | None, str | None]:
    async def load_current_version() -> tuple[LRRListResponse, str]:
        versions = await lrr_gateway.data_gateway.export_version() if query.base_permissions != () else None
        current_query = replace(query, order_source_version=versions["orders"]) if versions else query
        return await lrr_list_cache.get_or_load(current_query, lambda: _load(current_query))

    load_task = asyncio.create_task(load_current_version())
    if getattr(request, "_receive", None) is None:
        response, state = await load_task
        return response, state

    disconnect_task = asyncio.create_task(_wait_for_request_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            {load_task, disconnect_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if load_task in done:
            response, state = await load_task
            return response, state
        load_task.cancel()
        with suppress(asyncio.CancelledError):
            await load_task
        return None, None
    finally:
        disconnect_task.cancel()
        with suppress(asyncio.CancelledError):
            await disconnect_task


def _lrr_query(
    plannedDateFrom: str | None = None,
    plannedDateTo: str | None = None,
    ngDateFrom: str | None = None,
    ngDateTo: str | None = None,
    materialNumber: str | None = None,
    productModel: Annotated[list[str] | None, Query()] = None,
    base: Annotated[list[str] | None, Query()] = None,
    customerId: Annotated[list[str] | None, Query()] = None,
    orderTypes: Annotated[list[str] | None, Query()] = None,
    serialNumbers: Annotated[list[str] | None, Query()] = None,
    productionOrders: Annotated[list[str] | None, Query()] = None,
    salesOrders: Annotated[list[str] | None, Query()] = None,
    sortBy: str = "month",
    sortDir: str = "asc",
) -> LRRListQuery:
    _require_bounded_bom_scope(materialNumber, plannedDateFrom, plannedDateTo)
    if not plannedDateFrom and not plannedDateTo:
        plannedDateTo = _today_in_china()
    has_scope_filter = _has_lrr_scope_filter(
        materialNumber, productModel, base, customerId, serialNumbers, productionOrders, salesOrders
    )
    _validate_lrr_date_range(
        plannedDateFrom,
        plannedDateTo,
        "计划日期",
        require_scope_filter=not has_scope_filter,
    )
    _validate_lrr_date_range(
        ngDateFrom,
        ngDateTo,
        "故障日期",
        require_scope_filter=not has_scope_filter,
    )
    return LRRListQuery(
        planned_date_from=plannedDateFrom,
        planned_date_to=plannedDateTo,
        ng_date_from=ngDateFrom,
        ng_date_to=ngDateTo,
        material_number=materialNumber,
        product_models=tuple(sorted(set(productModel or []))),
        bases=tuple(sorted(set(base or []))),
        base_permissions=current_base_permissions(),
        customer_ids=tuple(sorted(set(customerId or []))),
        order_types=tuple(sorted(set(orderTypes or []))),
        serial_numbers=tuple(sorted(set(serialNumbers or []))),
        production_orders=tuple(sorted(set(productionOrders or []))),
        sales_orders=tuple(sorted(set(salesOrders or []))),
        sort_by=sortBy,
        sort_dir=sortDir,
    )


@router.get("/list", response_model=LRRListResponse)
@audit_log("QUERY", "lrr_list")
async def get_lrr_list(
    request: Request,
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    plannedDateFrom: str | None = None,
    plannedDateTo: str | None = None,
    ngDateFrom: str | None = None,
    ngDateTo: str | None = None,
    materialNumber: str | None = None,
    productModel: Annotated[list[str] | None, Query()] = None,
    base: Annotated[list[str] | None, Query()] = None,
    customerId: Annotated[list[str] | None, Query()] = None,
    orderTypes: Annotated[list[str] | None, Query()] = None,
    serialNumbers: Annotated[list[str] | None, Query()] = None,
    productionOrders: Annotated[list[str] | None, Query()] = None,
    salesOrders: Annotated[list[str] | None, Query()] = None,
    sortBy: str = "month",
    sortDir: str = "asc",
):
    query = replace(
        _lrr_query(
            plannedDateFrom=plannedDateFrom, plannedDateTo=plannedDateTo,
            ngDateFrom=ngDateFrom, ngDateTo=ngDateTo, materialNumber=materialNumber,
            productModel=productModel, base=base, customerId=customerId, orderTypes=orderTypes,
            serialNumbers=serialNumbers, productionOrders=productionOrders, salesOrders=salesOrders,
            sortBy=sortBy, sortDir=sortDir,
        ),
        page=page, limit=limit,
    )
    cached_query = _canonical_lrr_cache_query(query)
    response, _ = await _load_lrr_list_for_request(request, cached_query)
    if response is None:
        return Response(status_code=499)
    return _paginate_response(response, query)


@router.get("/export", response_model=LRRExportResponse)
@audit_log("QUERY", "lrr_export")
async def get_lrr_export(
    request: Request,
    query: Annotated[LRRListQuery, Depends(_lrr_query)],
    month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
):
    del request
    response, faults = await _load_snapshot(query, export_details=True, month=month)
    return LRRExportResponse(materials=response.items, faults=faults)


@router.get("/options", response_model=LRROptions)
@audit_log("QUERY", "lrr_options")
async def get_lrr_options(request: Request):
    del request
    return LRROptions(**(await lrr_gateway.options()))


@router.get("/filtered-orders", response_model=LRRFilteredOrdersResponse)
@audit_log("QUERY", "lrr_filtered_orders")
async def get_lrr_filtered_orders(
    request: Request,
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=500),
    plannedDateFrom: str | None = None,
    plannedDateTo: str | None = None,
    materialNumber: str | None = None,
    productModel: Annotated[list[str] | None, Query()] = None,
    base: Annotated[list[str] | None, Query()] = None,
    customerId: Annotated[list[str] | None, Query()] = None,
    orderTypes: Annotated[list[str] | None, Query()] = None,
    serialNumbers: Annotated[list[str] | None, Query()] = None,
    productionOrders: Annotated[list[str] | None, Query()] = None,
    salesOrders: Annotated[list[str] | None, Query()] = None,
    month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
):
    del request
    _require_bounded_bom_scope(materialNumber, plannedDateFrom, plannedDateTo)
    if not plannedDateFrom and not plannedDateTo:
        plannedDateTo = _today_in_china()
    has_scope_filter = _has_lrr_scope_filter(
        materialNumber, productModel, base, customerId, serialNumbers, productionOrders, salesOrders
    )
    _validate_lrr_date_range(
        plannedDateFrom,
        plannedDateTo,
        "计划日期",
        require_scope_filter=not has_scope_filter,
    )
    diagnostics = LRRJoinDiagnostics()
    bom = await _load_filtered_bom(
        tuple(serialNumbers or []),
        tuple(productionOrders or []),
        tuple(salesOrders or []),
        material_number=materialNumber,
        product_models=productModel,
        bases=base,
        customer_ids=tuple(sorted(set(customerId or []))),
        order_types=tuple(sorted(set(orderTypes or []))),
        exclude_rty_orders=False,
        diagnostics=diagnostics,
        month=month,
        planned_date_from=plannedDateFrom,
        planned_date_to=plannedDateTo,
    )
    items = []
    for row in bom:
        reasons = _filtered_order_reasons(row)
        if reasons:
            items.append(_serialize_filtered_order(row, reasons))
    items.sort(key=lambda item: (item.plannedDate, item.productionOrder, item.materialNumber), reverse=True)
    start = (page - 1) * limit
    page_items = items[start : start + limit]
    if page_items:
        reversed_values = await reversed_orders({item.productionOrder for item in page_items})
        for item in page_items:
            if normalize_order(item.productionOrder) in reversed_values:
                item.reversalFlag = "X"
    return LRRFilteredOrdersResponse(
        items=page_items,
        total=len(items),
        page=page,
        limit=limit,
        has_more=start + limit < len(items),
        joins=diagnostics,
    )


@router.get(
    "/fault-details",
    response_model=LRRFaultDetailsResponse,
    response_model_exclude_none=True,
)
@audit_log("QUERY", "lrr_fault_details")
async def get_lrr_fault_details(
    request: Request,
    plannedDateFrom: str | None = None,
    plannedDateTo: str | None = None,
    ngDateFrom: str | None = None,
    ngDateTo: str | None = None,
    materialNumber: str | None = None,
    productModel: Annotated[list[str] | None, Query()] = None,
    base: Annotated[list[str] | None, Query()] = None,
    customerId: Annotated[list[str] | None, Query()] = None,
    orderTypes: Annotated[list[str] | None, Query()] = None,
    serialNumbers: Annotated[list[str] | None, Query()] = None,
    productionOrders: Annotated[list[str] | None, Query()] = None,
    salesOrders: Annotated[list[str] | None, Query()] = None,
    month: str | None = Query(None, pattern=r"^\d{4}-\d{2}$"),
    limit: int = Query(50000, ge=1, le=50000),
    includeSourceFields: bool = False,
):
    del request
    _require_bounded_bom_scope(materialNumber, plannedDateFrom, plannedDateTo)
    if not plannedDateFrom and not plannedDateTo:
        plannedDateTo = _today_in_china()
    has_scope_filter = _has_lrr_scope_filter(
        materialNumber, productModel, base, customerId, serialNumbers, productionOrders, salesOrders
    )
    _validate_lrr_date_range(
        plannedDateFrom,
        plannedDateTo,
        "计划日期",
        require_scope_filter=not has_scope_filter,
    )
    _validate_lrr_date_range(
        ngDateFrom,
        ngDateTo,
        "故障日期",
        require_scope_filter=not has_scope_filter,
    )
    diagnostics = LRRJoinDiagnostics()
    bom = await _load_filtered_bom(
        tuple(serialNumbers or []),
        tuple(productionOrders or []),
        tuple(salesOrders or []),
        material_number=materialNumber,
        product_models=productModel,
        bases=base,
        customer_ids=tuple(sorted(set(customerId or []))),
        order_types=tuple(sorted(set(orderTypes or []))),
        exclude_rty_orders=True,
        diagnostics=diagnostics,
        month=month,
        planned_date_from=plannedDateFrom,
        planned_date_to=plannedDateTo,
    )
    faults = await lrr_gateway.load_order_faults(
        bom,
        diagnostics=diagnostics,
        serial_numbers=advanced_filters.values(serialNumbers),
        date_from=ngDateFrom,
        date_to=ngDateTo,
        include_details=True,
    )
    details = aggregate_lrr(
        bom,
        faults,
        include_source_fields=includeSourceFields,
        diagnostics=diagnostics,
    )[1]
    return LRRFaultDetailsResponse(
        items=details[:limit], total=len(details), truncated=len(details) > limit, joins=diagnostics
    )


@router.get("/usage-details", response_model=LRRUsageDetailsResponse)
@audit_log("QUERY", "lrr_usage_details")
async def get_lrr_usage_details(
    request: Request,
    materialNumber: str,
    month: str = Query(..., pattern=r"^\d{4}-\d{2}$"),
    plannedDateFrom: str | None = None,
    plannedDateTo: str | None = None,
    ngDateFrom: str | None = None,
    ngDateTo: str | None = None,
    productModel: Annotated[list[str] | None, Query()] = None,
    base: Annotated[list[str] | None, Query()] = None,
    customerId: Annotated[list[str] | None, Query()] = None,
    orderTypes: Annotated[list[str] | None, Query()] = None,
    serialNumbers: Annotated[list[str] | None, Query()] = None,
    productionOrders: Annotated[list[str] | None, Query()] = None,
    salesOrders: Annotated[list[str] | None, Query()] = None,
):
    del request
    _require_bounded_bom_scope(materialNumber, plannedDateFrom, plannedDateTo)
    if not plannedDateFrom and not plannedDateTo:
        plannedDateTo = _today_in_china()
    has_scope_filter = _has_lrr_scope_filter(
        materialNumber, productModel, base, customerId, serialNumbers, productionOrders, salesOrders
    )
    _validate_lrr_date_range(
        plannedDateFrom,
        plannedDateTo,
        "计划日期",
        require_scope_filter=not has_scope_filter,
    )
    _validate_lrr_date_range(
        ngDateFrom,
        ngDateTo,
        "故障日期",
        require_scope_filter=not has_scope_filter,
    )
    diagnostics = LRRJoinDiagnostics()
    bom = await _load_filtered_bom(
        tuple(serialNumbers or []),
        tuple(productionOrders or []),
        tuple(salesOrders or []),
        material_number=materialNumber,
        product_models=productModel,
        bases=base,
        customer_ids=tuple(sorted(set(customerId or []))),
        order_types=tuple(sorted(set(orderTypes or []))),
        exclude_rty_orders=True,
        diagnostics=diagnostics,
        month=month,
        planned_date_from=plannedDateFrom,
        planned_date_to=plannedDateTo,
    )
    response = _usage_by_order(bom, materialNumber, month)
    response.joins = diagnostics
    return response
