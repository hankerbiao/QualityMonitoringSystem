"""Raw LRR data loading from the independent data gateway.

This module only normalizes gateway documents and applies source filters.  LRR
quantities, fault matching, grouping and rates remain in ``api.lrr``.
"""

from __future__ import annotations

import asyncio
import calendar
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from time import perf_counter
from typing import Any

from app.base_access import base_allowed, current_base_permissions
from app.core.logger import log_info
from app.schemas.lrr import LRRJoinDiagnostics
from app.services.data_gateway_client import DataGatewayError, data_gateway
from app.services.lrr_normalization import (
    compact_date,
    month_bounds,
    month_from_date,
    normalize_material_number,
    normalize_production_order,
    normalize_sales_order,
    source_data,
)
from app.services.pn_order_filter import is_excluded_order
from app.services.rty_shared import REPAIR_DISPLAY_FIELDS, normalize_order, order_variants

MAX_BATCH_ORDER_FILTERS = 200
MAX_BATCH_SN_FILTERS = 1_000
MAX_BATCH_FULL_FAULT_FILTERS = 100
MAX_LRR_BOM_ROWS = 1_000_000
MATERIAL_DAILY_SPLIT_MAX_DAYS = 62


def _norm_material_number(value: Any) -> str:
    """Convert a displayed SAP PN back to its 18-character internal value."""
    text = str(value or "").strip()
    return text.zfill(18) if text.isdigit() and len(text) <= 18 else text


def _split_values(value: str | None) -> list[str]:
    return [item.strip() for item in str(value or "").replace("，", ",").split(",") if item.strip()]


def normalize_bom(item: dict[str, Any]) -> dict[str, Any]:
    data = source_data(item)
    return {
        **data,
        "_id": item.get("id") or data.get("_id"),
        "AUFNR_1": data.get("AUFNR_1", ""),
        "VBELN_EX": data.get("VBELN_EX", ""),
        "MENGE_A": data.get("MENGE_A", 0),
        "BWART": str(data.get("BWART", "") or "").strip(),
        "CXFLG": str(data.get("CXFLG", "") or "").strip().upper(),
        "MATNR": data.get("MATNR", ""),
        "MAKTX": data.get("MAKTX", ""),
        "LGORT": data.get("LGORT", ""),
        "GSTRS": str(data.get("GSTRS", ""))[:10],
        "BUDAT_MKPF": str(data.get("BUDAT_MKPF", ""))[:8],
    }


def normalize_fault(item: dict[str, Any]) -> dict[str, Any]:
    data = source_data(item)
    # Some repair records store the replaced material in RECORD01REPAIRM
    # instead of MATNR. Keep MATNR as the canonical field for LRR matching,
    # but only fall back when MATNR is genuinely empty.
    material_number = (
        str(data.get("MATNR") or "").strip() or str(data.get("RECORD01REPAIRM") or "").strip()
    )
    return {
        **data,
        "_id": item.get("id") or data.get("_id"),
        "AUFNR": data.get("AUFNR", ""),
        "VBELN": data.get("VBELN", ""),
        "PCODE": data.get("PCODE", ""),
        "ZNGGZ": data.get("ZNGGZ", ""),
        "ZNGWD": data.get("ZNGWD", ""),
        "ZWXWD": data.get("ZWXWD", ""),
        "GSTRS": data.get("GSTRS", data.get("plannedStartDate", "")),
        "ZJXMC": data.get("ZJXMC", ""),
        "MATNR": material_number,
    }


def normalize_fault_lookup(item: dict[str, Any]) -> dict[str, Any]:
    """Adapt the lookup endpoint's link envelope to the SAP fault contract."""
    data = source_data(item)
    if any(field in data for field in ("AUFNR", "VBELN", "PCODE")):
        return normalize_fault(item)
    return normalize_fault(
        {
            **data,
            "id": item.get("id"),
            "AUFNR": item.get("productionOrder", ""),
            "VBELN": item.get("salesOrder", ""),
            "PCODE": item.get("serialNumber", ""),
        }
    )


def _fault_source_key(row: dict[str, Any]) -> str:
    return str(row.get("_source_key") or row.get("_id") or "").strip()


def _merge_full_fault_rows(
    rows: list[dict[str, Any]], full_rows: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    full_by_key = {key: row for row in full_rows if (key := _fault_source_key(row))}
    return [full_by_key.get(_fault_source_key(row), row) for row in rows]


@dataclass(frozen=True)
class _Order:
    production: str
    sales: str
    planned: str
    base: str
    customer: str
    model: str
    order_type: str
    status: str
    quantity: str

    @classmethod
    def from_row(cls, item: dict[str, Any]) -> _Order:
        raw = source_data(item)
        planned = compact_date(raw.get("GSTRS", item.get("plannedStartDate")))
        try:
            planned = date.fromisoformat(f"{planned[:4]}-{planned[4:6]}-{planned[6:]}").isoformat()
        except ValueError:
            planned = ""
        quantity = item.get("orderQuantity")
        if quantity is None or quantity == "":
            quantity = raw.get("GAMNG", "")
        return cls(
            production=normalize_production_order(item.get("aufnr") or raw.get("AUFNR")),
            sales=normalize_sales_order(item.get("salesOrder") or raw.get("VBELN")),
            planned=planned,
            base=str(item.get("inventoryLocation") or raw.get("LGORT") or "").strip(),
            customer=str(item.get("customerId") or raw.get("KID") or "").strip(),
            model=str(item.get("productionModel") or raw.get("MAKTX_TH") or "").strip(),
            order_type=str(raw.get("AUART") or item.get("AUART") or "").strip(),
            status=str(raw.get("ZSTAT") or item.get("ZSTAT") or "").strip(),
            quantity=str(quantity).strip() if quantity is not None else "",
        )


async def load_order_bom(
    *,
    production_order: str | None = None,
    sales_order: str | None = None,
    material_number: str | None = None,
    product_models: list[str] | None = None,
    bases: list[str] | None = None,
    customer_ids: tuple[str, ...] = (),
    order_types: tuple[str, ...] = (),
    exclude_rty_orders: bool = False,
    month: str | None = None,
    planned_date_from: str | None = None,
    planned_date_to: str | None = None,
    diagnostics: LRRJoinDiagnostics,
    source_version: str | None = None,
) -> list[dict[str, Any]]:
    """Read the current order cohort, then fetch its BOM without a posting date filter."""
    if current_base_permissions() == ():
        return []
    requested = {normalize_production_order(value) for value in _split_values(production_order)}
    sales = {normalize_sales_order(value) for value in _split_values(sales_order)}
    models = set(product_models or ())
    selected_bases = set(bases or ())
    customers = set(customer_ids)
    if "__NO_CUSTOMER_ID__" in customers:
        customers.remove("__NO_CUSTOMER_ID__")
        customers.add("")
    month_start, month_end = month_bounds(month)
    if month and not month_start:
        return []
    start = max(planned_date_from or "", month_start)
    end = min((value for value in (planned_date_to, month_end) if value), default="")
    if start and end and start > end:
        return []
    date_filters = {key: value for key, value in (("dateFrom", start), ("dateTo", end)) if value}
    material = _norm_material_number(material_number)
    material_key = normalize_material_number(material)
    material_postings: list[dict[str, Any]] | None = None
    if material and not requested and (not start or not end):
        # An open-ended PN query can discover its candidate orders on the
        # material index. The order rows below still control period and scope.
        try:
            material_postings = await data_gateway.all_bom_rows(
                materialCode=material, require_bwart=True, require_gstrs=False,
            )
        except DataGatewayError as exc:
            if exc.code not in {"DATA_GATEWAY_TIMEOUT", "QUERY_TOO_LARGE"}:
                raise
        if material_postings is not None:
            requested = {
                production for item in material_postings
                if normalize_material_number(source_data(item).get("MATNR")) == material_key
                and (production := normalize_production_order(source_data(item).get("AUFNR_1")))
            }

    def matches_scope(order: _Order) -> bool:
        return (
            base_allowed(order.base)
            and (not sales or order.sales in sales)
            and (not models or order.model in models)
            and (not customers or order.customer in customers)
            and (not order_types or order.order_type in order_types)
        )

    if source_version is None:
        versions = await data_gateway.export_version()
        source_version = versions["orders"] if versions else ""
    version_options = {"source_version": source_version} if source_version else {}
    if not requested and material_postings is None:
        seed = await data_gateway.all_orders(**date_filters, **version_options)
        # A scoped seed limits IO. The undated re-read below checks every
        # source for each candidate, including duplicates outside the period.
        requested = {
            order.production for row in seed
            if (order := _Order.from_row(row)).production and matches_scope(order)
        }

    semaphore = asyncio.Semaphore(8)

    async def read_orders(chunk: list[str]) -> list[dict[str, Any]]:
        async with semaphore:
            return await data_gateway.all_orders(
                productionOrder=",".join(map(normalize_order, chunk)), **version_options,
            )

    order_batches = await asyncio.gather(*(
        read_orders(chunk) for chunk in _chunked(sorted(requested), MAX_BATCH_ORDER_FILTERS)
    ))
    candidates: dict[str, set[_Order]] = defaultdict(set)
    for row in (row for batch in order_batches for row in batch):
        order = _Order.from_row(row)
        if order.production in requested:
            candidates[order.production].add(order)

    # For restricted users, a missing key cannot establish base ownership.
    if current_base_permissions() is None:
        diagnostics.orderMissing += len(requested - candidates.keys())
    orders: dict[str, _Order] = {}
    for production, matches in candidates.items():
        if not any(matches_scope(order) for order in matches):
            continue
        if len(matches) > 1:
            diagnostics.orderConflicts += 1
            continue
        order = next(iter(matches))
        if not order.planned:
            diagnostics.orderWithoutPlannedDate += 1
            continue
        if (start and order.planned < start) or (end and order.planned > end):
            continue
        if exclude_rty_orders and is_excluded_order(order.status, order.order_type):
            continue
        orders[production] = order

    async def read_bom(chunk: list[str]) -> list[dict[str, Any]]:
        filters = {"productionOrder": ",".join(chunk)}
        if material:
            filters["materialCode"] = material
        try:
            async with semaphore:
                return await data_gateway.all_bom_rows(
                    require_bwart=True, require_gstrs=False, **filters,
                )
        except DataGatewayError as exc:
            if len(chunk) == 1 or exc.code not in {"DATA_GATEWAY_TIMEOUT", "QUERY_TOO_LARGE"}:
                raise
            middle = len(chunk) // 2
            left, right = await asyncio.gather(read_bom(chunk[:middle]), read_bom(chunk[middle:]))
            return left + right

    batches = [material_postings] if material_postings is not None else await asyncio.gather(*(
        read_bom(chunk) for chunk in _chunked(sorted(orders), MAX_BATCH_ORDER_FILTERS)
    ))
    if sum(map(len, batches)) > MAX_LRR_BOM_ROWS:
        raise DataGatewayError("LRR BOM 查询结果超过处理上限，请缩小筛选范围", code="QUERY_TOO_LARGE")

    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    anonymous_occurrences: dict[str, int] = {}
    for batch in batches:
        batch_occurrences: dict[str, int] = defaultdict(int)
        for item in batch:
            row = normalize_bom(item)
            row.pop("GSTRS_DATE", None)
            row.pop("GSTRS", None)
            if material_key and normalize_material_number(row.get("MATNR")) != material_key:
                continue
            identity = str(row.get("_id") or "").strip()
            if identity:
                if identity in seen:
                    continue
                seen.add(identity)
            else:
                fingerprint = repr(row)
                batch_occurrences[fingerprint] += 1
                if batch_occurrences[fingerprint] <= anonymous_occurrences.get(fingerprint, 0):
                    continue
                anonymous_occurrences[fingerprint] = batch_occurrences[fingerprint]
            production = normalize_production_order(row.get("AUFNR_1"))
            if not (order := orders.get(production)):
                if base_allowed(row.get("LGORT")) and (material_postings is None or not production):
                    diagnostics.bomUnmatched += 1
                continue
            posting_base = str(row.get("LGORT") or "").strip()
            if selected_bases and not ({order.base, posting_base} & selected_bases):
                continue
            posting_sales = normalize_sales_order(row.get("VBELN_EX"))
            if posting_sales and order.sales and posting_sales != order.sales:
                diagnostics.bomConflicts += 1
                continue
            row.update(
                AUFNR_1=order.production,
                VBELN_EX=order.sales,
                GSTRS=order.planned,
                _base=posting_base or order.base,
                _customer_id=order.customer,
                _product_model=order.model,
                _order_type=order.order_type,
                _order_status=order.status,
                _planned_quantity=order.quantity,
            )
            rows.append(row)
    if material and rows and not any(row.get("MAKTX") for row in rows):
        descriptions = await material_descriptions(
            list({str(row["MATNR"]) for row in rows}), require_gstrs=False,
        )
        for row in rows:
            row["_match_description"] = ""
            row["MAKTX"] = descriptions.get(str(row["MATNR"]), "")
    return rows


async def load_bom(
    *,
    production_order: str | None = None,
    sales_order: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    material_number: str | None = None,
    product_models: list[str] | None = None,
    bases: list[str] | None = None,
    product_model: str | None = None,
    base: str | None = None,
    customer_ids: tuple[str, ...] = (),
    order_types: tuple[str, ...] = (),
    include_order_metadata: bool = False,
    exclude_rty_orders: bool = False,
    verify_order_exists: bool = False,
    month: str | None = None,
    planned_date_from: str | None = None,
    planned_date_to: str | None = None,
) -> list[dict[str, Any]]:
    if current_base_permissions() == ():
        return []
    production_values = {normalize_production_order(value) for value in _split_values(production_order)}
    sales_values = {normalize_sales_order(value) for value in _split_values(sales_order)} - {""}
    has_order_filter = bool(production_values or sales_values)
    date_start, date_end = date_from or planned_date_from or "", date_to or planned_date_to or ""
    requested_month = month_from_date(month)
    requested_date_from = compact_date(planned_date_from)
    requested_date_to = compact_date(planned_date_to)
    base_filters = {
        "dateFrom": date_start,
        "dateTo": date_end,
        "timeField": "planned",
        "materialCode": _norm_material_number(material_number),
    }

    async def read_bom(**filters: str) -> list[dict[str, Any]]:
        try:
            return await data_gateway.all_bom_rows(require_bwart=True, **filters)
        except DataGatewayError as exc:
            if exc.code != "DATA_GATEWAY_TIMEOUT":
                raise
            try:
                start = date.fromisoformat(filters.get("dateFrom", ""))
                end = date.fromisoformat(filters.get("dateTo", ""))
            except ValueError:
                raise exc from None
            if start >= end:
                raise
            middle = start + timedelta(days=(end - start).days // 2)
            first = await read_bom(**{**filters, "dateTo": middle.isoformat()})
            second = await read_bom(
                **{**filters, "dateFrom": (middle + timedelta(days=1)).isoformat()}
            )
            return first + second

    # A material-specific range is selective but the gateway can still scan
    # the whole date interval before applying the material index. Daily
    # requests keep each source scan narrow and run concurrently. Restrict
    # this optimization to short PN-scoped ranges so broad model queries do
    # not turn into hundreds of gateway requests.
    daily_dates: list[date] = []
    if not has_order_filter and material_number and date_start and date_end:
        try:
            start = date.fromisoformat(date_start)
            end = date.fromisoformat(date_end)
        except ValueError:
            start = end = None
        if start and end and start < end:
            span_days = (end - start).days + 1
            if span_days <= MATERIAL_DAILY_SPLIT_MAX_DAYS:
                daily_dates = [start + timedelta(days=index) for index in range(span_days)]

    windows = [(date_start, date_end)]
    concurrency = 4
    if daily_dates:
        windows = [(day.isoformat(), day.isoformat()) for day in daily_dates]
        concurrency = 16
    elif not has_order_filter and date_start and date_end:
        try:
            start = date.fromisoformat(date_start)
            end = date.fromisoformat(date_end)
        except ValueError:
            start = end = None
        if start and end and (end - start).days + 1 > MATERIAL_DAILY_SPLIT_MAX_DAYS:
            windows = []
            cursor = start.replace(day=1)
            while cursor <= end:
                month_end = cursor.replace(day=calendar.monthrange(cursor.year, cursor.month)[1])
                windows.append((max(start, cursor).isoformat(), min(end, month_end).isoformat()))
                cursor = month_end + timedelta(days=1)

    semaphore = asyncio.Semaphore(concurrency)

    order_filters = [
        {
            **({"productionOrder": ",".join(production)} if production else {}),
            **({"salesOrder": ",".join(sales)} if sales else {}),
        }
        for production in (_chunked(sorted(production_values), MAX_BATCH_ORDER_FILTERS) or [[]])
        for sales in (_chunked(sorted(sales_values), MAX_BATCH_ORDER_FILTERS) or [[]])
    ]

    async def read_window(start: str, end: str, orders: dict[str, str]) -> list[dict[str, Any]]:
        async with semaphore:
            return await read_bom(**{**base_filters, **orders, "dateFrom": start, "dateTo": end})

    bom_stream_started_at = perf_counter()
    batches = await asyncio.gather(*(
        read_window(start, end, orders) for start, end in windows for orders in order_filters
    ))
    bom_stream_ms = (perf_counter() - bom_stream_started_at) * 1000
    raw_rows = [item for batch in batches for item in batch]

    # The low-overhead stream intentionally uses a narrow projection on some
    # gateway versions and therefore has no material description. A PN-scoped
    # description lookup stays bounded: one description per material, not every
    # historical posting of that material.
    if (
        material_number
        and raw_rows
        and not any(normalize_bom(item).get("MAKTX") for item in raw_rows)
    ):
        materials = list(
            dict.fromkeys(str(normalize_bom(item).get("MATNR") or "").strip() for item in raw_rows)
        )
        descriptions = await material_descriptions([value for value in materials if value])
        for item in raw_rows:
            material = str(normalize_bom(item).get("MATNR") or "").strip()
            description = descriptions.get(material, "")
            if description:
                item["_match_description"] = str(item.get("MAKTX") or "").strip()
                item["MAKTX"] = description
    seen: set[str] = set()
    anonymous_occurrences: dict[str, int] = {}
    rows = []
    for batch in batches:
        batch_occurrences: dict[str, int] = {}
        for item in batch:
            normalized = normalize_bom(item)
            identity = normalized.get("id") or normalized.get("_id")
            if identity:
                key = str(identity)
                if key not in seen:
                    seen.add(key)
                    rows.append(normalized)
                continue
            fingerprint = repr(normalized)
            batch_occurrences[fingerprint] = batch_occurrences.get(fingerprint, 0) + 1
            if batch_occurrences[fingerprint] > anonymous_occurrences.get(fingerprint, 0):
                anonymous_occurrences[fingerprint] = batch_occurrences[fingerprint]
                rows.append(normalized)
    for row in rows:
        production = normalize_production_order(row.get("AUFNR_1"))
        sales = str(row.get("VBELN_EX") or "").strip()
        row["AUFNR_1"] = production
        if production_values and production not in production_values:
            row["_skip"] = True
        if sales_values and normalize_sales_order(sales) not in sales_values:
            row["_skip"] = True
        row_month = month_from_date(row.get("GSTRS"))
        if requested_month and row_month != requested_month:
            row["_skip"] = True
        planned_date = compact_date(row.get("GSTRS"))
        if requested_date_from and (not planned_date or planned_date < requested_date_from):
            row["_skip"] = True
        if requested_date_to and (not planned_date or planned_date > requested_date_to):
            row["_skip"] = True
    rows = [row for row in rows if not row.get("_skip")]
    if not rows:
        return []
    # BOM does not consistently carry customer/base in the source view. Join
    # order metadata only when the caller or base permissions require it, and
    # keep that lookup within the same date/scope whenever possible.
    product_models = [*(product_models or []), *([product_model] if product_model else [])]
    bases = [*(bases or []), *([base] if base else [])]
    needs_metadata = bool(
        include_order_metadata
        or exclude_rty_orders
        or verify_order_exists
        or bases
        or customer_ids
        or product_models
        or order_types
        or current_base_permissions() is not None
    )
    selected_customer_ids = set(customer_ids)
    include_empty_customer = "__NO_CUSTOMER_ID__" in selected_customer_ids
    selected_customer_ids.discard("__NO_CUSTOMER_ID__")
    order_numbers = {row["AUFNR_1"] for row in rows} - {""}

    async def orders_by_number(numbers: set[str], **filters: str) -> list[dict[str, Any]]:
        async def fetch(chunk: list[str]) -> list[dict[str, Any]]:
            async with semaphore:
                return await data_gateway.all_orders(productionOrder=",".join(chunk), **filters)

        batches = await asyncio.gather(*(fetch(chunk) for chunk in _chunked(sorted(numbers), MAX_BATCH_ORDER_FILTERS)))
        return [item for batch in batches for item in batch]

    metadata_started_at = perf_counter()
    metadata: dict[str, tuple[str, str, str, str, str, Any]] = {}

    def add_order(item: dict[str, Any], *, keep_existing: bool = False) -> None:
        key = normalize_production_order(item.get("aufnr"))
        if key not in order_numbers or (keep_existing and key in metadata):
            return
        order_data = source_data(item)
        planned_quantity = item.get("orderQuantity")
        if planned_quantity is None or not str(planned_quantity).strip():
            planned_quantity = order_data.get("GAMNG")
        metadata[key] = (
            str(item.get("inventoryLocation", "")).strip(),
            str(item.get("customerId", "")).strip(),
            str(item.get("productionModel", "")).strip(),
            str(order_data.get("AUART") or item.get("AUART") or "").strip(),
            str(order_data.get("ZSTAT") or item.get("ZSTAT") or "").strip(),
            planned_quantity,
        )

    if needs_metadata:
        metadata_filters = {key: value for key, value in (("dateFrom", date_start), ("dateTo", date_end)) if value}
        if selected_customer_ids and not include_empty_customer:
            metadata_filters["customer"] = ",".join(sorted(selected_customer_ids))
        if has_order_filter:
            orders = await orders_by_number(order_numbers, **metadata_filters)
        else:
            orders = await data_gateway.all_orders(**metadata_filters)
        for item in orders:
            add_order(item)
        if verify_order_exists:
            for item in await orders_by_number(order_numbers - metadata.keys()):
                add_order(item, keep_existing=True)
    metadata_load_ms = (perf_counter() - metadata_started_at) * 1000
    allowed_bases = set(bases or [])
    allowed_models = set(product_models or [])
    result = []
    for row in rows:
        production_order = normalize_production_order(row.get("AUFNR_1"))
        metadata_values = metadata.get(production_order)
        row["_order_missing"] = verify_order_exists and metadata_values is None
        if row["_order_missing"] and exclude_rty_orders:
            continue
        if metadata_values is None:
            (
                base_value,
                customer,
                model,
                order_type,
                order_status,
                planned_quantity,
            ) = "", "", "", "", "", None
        else:
            base_value, customer, model, order_type, order_status, planned_quantity = (
                metadata_values
            )
        if not base_allowed(base_value or row.get("LGORT")):
            continue
        if allowed_bases and not ({str(row.get("LGORT") or "").strip(), base_value} & allowed_bases):
            continue
        if customer_ids and customer not in selected_customer_ids and not (include_empty_customer and not customer):
            continue
        if allowed_models and model not in allowed_models:
            continue
        if order_types and order_type not in order_types:
            continue
        if exclude_rty_orders and is_excluded_order(order_status, order_type):
            continue
        row["_base"] = str(row.get("LGORT") or base_value).strip()
        row["_customer_id"] = customer
        row["_product_model"] = model
        row["_order_type"] = order_type
        row["_order_status"] = order_status
        row["_planned_quantity"] = planned_quantity
        result.append(row)
    log_info(
        "LRR gateway BOM timings "
        f"bom_stream_ms={bom_stream_ms:.1f} metadata_load_ms={metadata_load_ms:.1f} "
        f"bom_rows={len(result)}"
    )
    return result


def _chunked(values: list[str], size: int) -> list[list[str]]:
    return [values[index : index + size] for index in range(0, len(values), size)]


def _descriptions_from_rows(rows: list[dict[str, Any]]) -> dict[str, str]:
    found: dict[str, str] = {}
    for row in rows:
        normalized = normalize_bom(row)
        material = str(normalized.get("MATNR") or "").strip()
        description = str(normalized.get("MAKTX") or "").strip()
        if material and description and material not in found:
            found[material] = description
    return found


async def _descriptions_from_pages(materials: list[str]) -> dict[str, str]:
    """Read one described posting per PN from the full view.

    Used only when a gateway stream omits MAKTX. Stop as soon as the PN is
    described, and stop immediately if a page does not contain that PN. Older
    gateways can ignore a material filter; continuing would page the full
    posting history.
    """
    found: dict[str, str] = {}
    for material in materials:
        for page in range(1, 4):
            payload = await data_gateway.view(
                "ZSGV_ZSD124",
                page=page,
                page_size=100,
                materialCode=material,
            )
            items = payload.get("items") if isinstance(payload, dict) else None
            if not isinstance(items, list) or not items:
                break
            page_rows = [item for item in items if isinstance(item, dict)]
            descriptions = _descriptions_from_rows(page_rows)
            if material in descriptions:
                found[material] = descriptions[material]
                break
            page_materials = {
                str(normalize_bom(item).get("MATNR") or "").strip() for item in page_rows
            }
            if material not in page_materials:
                break
    return found


async def _descriptions_for_codes(
    materials: list[str], *, require_gstrs: bool,
) -> tuple[dict[str, str], bool]:
    options = {} if require_gstrs else {"require_gstrs": False}
    rows = await data_gateway.all_bom_rows(materialCode=",".join(materials), **options)
    found = _descriptions_from_rows(rows)
    if rows and not found:
        return await _descriptions_from_pages(materials), True
    return found, False


async def material_descriptions(
    material_numbers: list[str], *, require_gstrs: bool = True,
) -> dict[str, str]:
    """Load one description per PN without paging every historical posting."""
    materials = list(
        dict.fromkeys(
            str(value or "").strip() for value in material_numbers if str(value or "").strip()
        )
    )
    if not materials:
        return {}
    result: dict[str, str] = {}
    try:
        for chunk in _chunked(materials, 20):
            found, used_pages = await _descriptions_for_codes(chunk, require_gstrs=require_gstrs)
            for material in chunk:
                if description := found.get(material):
                    result[material] = description
            omitted = [material for material in chunk if material not in result]
            # A chunk can hit the gateway row cap before every PN appears.
            # Retry those PN values alone instead of reading the whole chunk again.
            # Paging already visits each requested PN, so it must not be repeated.
            if omitted and found and not used_pages and len(chunk) > 1:
                for material in omitted:
                    single, _used_pages = await _descriptions_for_codes([material], require_gstrs=require_gstrs)
                    if description := single.get(material):
                        result[material] = description
    except DataGatewayError:
        return result
    return result


async def load_faults(
    *,
    production_orders: set[str],
    sales_orders: set[str] | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    month: str | None = None,
    include_details: bool = True,
    time_field: str = "planned",
) -> list[dict[str, Any]]:
    sales_orders = sales_orders or set()
    if not production_orders and not sales_orders:
        return []
    if month and not date_from and not date_to:
        date_from, date_to = month_bounds(month)
    date_start, date_end = date_from or "", date_to or ""
    time_options = {"time_field": time_field} if time_field else {}
    # A broad GET would page through the complete repair collection. Indexed
    # POST lookups keep the query selective even when thousands of BOM orders
    # are involved.
    semaphore = asyncio.Semaphore(12)

    async def fetch_by_production_order(chunk: list[str]) -> list[dict[str, Any]]:
        async with semaphore:
            return await data_gateway.fault_lookup(
                production_orders=chunk,
                date_from=date_start,
                date_to=date_end,
                **time_options,
            )

    async def fetch_by_sales_order(chunk: list[str]) -> list[dict[str, Any]]:
        async with semaphore:
            return await data_gateway.fault_lookup(
                sales_orders=chunk,
                date_from=date_start,
                date_to=date_end,
                **time_options,
            )

    lookup_requests = []
    variants = order_variants(sorted(production_orders))
    lookup_requests.extend(
        fetch_by_production_order(variants[index : index + MAX_BATCH_ORDER_FILTERS])
        for index in range(0, len(variants), MAX_BATCH_ORDER_FILTERS)
    )
    sales = sorted(filter(None, {normalize_sales_order(value) for value in sales_orders}))
    lookup_requests.extend(
        fetch_by_sales_order(sales[index : index + MAX_BATCH_ORDER_FILTERS])
        for index in range(0, len(sales), MAX_BATCH_ORDER_FILTERS)
    )
    # The gateway's indexed sales-order lookup is not consistent across
    # deployments: some indexes store the SAP-padded value, others the
    # normalized value. Query both forms when they differ.
    padded_sales = sorted(
        {
            str(value).strip().rsplit("--", 1)[0]
            for value in sales_orders
            if str(value).strip().rsplit("--", 1)[0]
            and str(value).strip().rsplit("--", 1)[0] not in sales
        }
    )
    lookup_requests.extend(
        fetch_by_sales_order(padded_sales[index : index + MAX_BATCH_ORDER_FILTERS])
        for index in range(0, len(padded_sales), MAX_BATCH_ORDER_FILTERS)
    )
    batches = await asyncio.gather(*lookup_requests)
    links = [normalize_fault_lookup(item) for batch in batches for item in batch]
    sns = sorted({str(row.get("PCODE") or "").strip() for row in links if row.get("PCODE")})
    if not sns:
        return links

    async def fetch_details(chunk: list[str]) -> list[dict[str, Any]]:
        async with semaphore:
            return await data_gateway.fault_rows_by_sns(
                chunk,
                date_from=date_start,
                date_to=date_end,
                **time_options,
            )

    detail_batches = await asyncio.gather(
        *(
            fetch_details(sns[index : index + MAX_BATCH_SN_FILTERS])
            for index in range(0, len(sns), MAX_BATCH_SN_FILTERS)
        )
    )
    details = [normalize_fault(item) for batch in detail_batches for item in batch]
    missing_full_rows = (
        sorted(
            {
                str(row.get("PCODE") or "").strip()
                for row in details
                if _fault_source_key(row) and (
                    not row.get("ZNGWD") or not row.get("ZWXWD") or any(
                        field not in row
                        for field in ("ZNGWD3", "ZWXWD3", "U_FIX", "ZWXDT", *REPAIR_DISPLAY_FIELDS)
                    )
                )
            }
        )
        if include_details
        else []
    )
    if missing_full_rows:
        full_detail_batches = await asyncio.gather(
            *(
                data_gateway.fault_rows_by_host_barcodes(
                    missing_full_rows[index : index + MAX_BATCH_FULL_FAULT_FILTERS],
                    date_from=date_start,
                    date_to=date_end,
                    **time_options,
                )
                for index in range(0, len(missing_full_rows), MAX_BATCH_FULL_FAULT_FILTERS)
            )
        )
        full_details = [normalize_fault(item) for batch in full_detail_batches for item in batch]
        details = _merge_full_fault_rows(details, full_details)
    resolved_sns = {str(row.get("PCODE") or "").strip() for row in details}
    # Keep lookup-only rows when the detailed source has no matching SN,
    # so a transiently incomplete detail index does not undercount LRR.
    return details + [
        row for row in links if str(row.get("PCODE") or "").strip() not in resolved_sns
    ]


async def load_order_faults(
    bom_rows: list[dict[str, Any]],
    *,
    diagnostics: LRRJoinDiagnostics,
    include_details: bool,
    serial_numbers: set[str],
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[dict[str, Any]]:
    """Join repairs through AUFNR and project the same plan date used by the BOM."""
    orders = {
        normalize_production_order(row["AUFNR_1"]): (row["GSTRS"], row.get("VBELN_EX"))
        for row in bom_rows if row.get("AUFNR_1") and row.get("GSTRS")
    }
    if not orders:
        return []
    faults = await load_faults(
        production_orders=set(orders),
        include_details=include_details,
        time_field="",
    )
    start, end = compact_date(date_from), compact_date(date_to)
    result = []
    for fault in faults:
        if serial_numbers and str(fault.get("PCODE") or "").strip() not in serial_numbers:
            continue
        production = normalize_production_order(fault.get("AUFNR"))
        if production not in orders:
            if current_base_permissions() is None:
                diagnostics.faultUnmatched += 1
            continue
        planned, sales = orders[production]
        fault_sales = normalize_sales_order(fault.get("VBELN"))
        if fault_sales and sales and fault_sales != normalize_sales_order(sales):
            diagnostics.faultConflicts += 1
            continue
        planned_value = compact_date(planned)
        if (start and planned_value < start) or (end and planned_value > end):
            continue
        row = {key: value for key, value in fault.items() if key not in {"GSTRS_DATE", "plannedStartDate"}}
        row["GSTRS"] = planned
        result.append(row)
    return result


async def _lrr_options_for_base(base: str = "") -> dict[str, list[str]]:
    try:
        return (
            await data_gateway.order_options(base=base)
            if base
            else await data_gateway.order_options()
        )
    except DataGatewayError as exc:
        unused_fields = ("productionOrders", "salesOrders", "materialNumbers")
        if not any(str(exc).startswith(f"订单选项 {field} 超过 ") for field in unused_fields):
            raise

    # Older gateways return all option fields together, so an unused large
    # field can prevent LRR's model/base/customer options from loading.
    orders = await data_gateway.all_orders(**({"base": base} if base else {}))
    values: dict[str, set[str]] = {"productModels": set(), "bases": set(), "customerIds": set()}
    for order in orders:
        location = str(order.get("inventoryLocation") or "").strip()
        if not base_allowed(location):
            continue
        for key, field in (
            ("productModels", "productionModel"),
            ("bases", "inventoryLocation"),
            ("customerIds", "customerId"),
        ):
            value = str(order.get(field) or "").strip()
            if value:
                values[key].add(value)
    return {key: sorted(items) for key, items in values.items()}


async def options() -> dict[str, list[str]]:
    scope = current_base_permissions()
    if scope == ():
        return {key: [] for key in ("materialNumbers", "productModels", "bases", "customerIds", "orderTypes")}
    if scope is None:
        option_sets = [await _lrr_options_for_base()]
    else:
        option_sets = await asyncio.gather(*(_lrr_options_for_base(base) for base in scope))
    models: set[str] = set()
    bases: set[str] = set()
    customers: set[str] = set()
    materials: set[str] = set()
    order_types: set[str] = set()
    for options_data in option_sets:
        materials.update(options_data.get("materialNumbers", []))
        models.update(options_data["productModels"])
        bases.update(options_data["bases"])
        customers.update(options_data["customerIds"])
    order_batches = (
        [await data_gateway.all_orders()]
        if scope is None
        else await asyncio.gather(*(data_gateway.all_orders(base=base) for base in scope))
    )
    for order in (item for batch in order_batches for item in batch):
        raw = source_data(order)
        if base_allowed(order.get("inventoryLocation") or raw.get("LGORT")):
            value = str(raw.get("AUART") or "").strip()
            if value:
                order_types.add(value)
    return {
        "materialNumbers": sorted(value for value in materials if value),
        "productModels": sorted(value for value in models if value),
        "bases": sorted(value for value in bases if value),
        "customerIds": sorted(value for value in customers if value),
        "orderTypes": sorted(order_types),
    }
