"""DOA dashboard aggregation backed exclusively by the data gateway."""

from __future__ import annotations

import asyncio
import math
import re
from collections.abc import Awaitable, Iterable
from datetime import datetime, timedelta, timezone
from time import perf_counter
from typing import Any
from urllib.parse import urlencode
from weakref import WeakValueDictionary
from zoneinfo import ZoneInfo

from motor.motor_asyncio import AsyncIOMotorClient

from app.core.config import get_settings
from app.core.logger import log_info
from app.schemas.doa import (
    DoaDashboardResponse,
    DoaDimensionItem,
    DoaFilters,
    DoaPartCount,
    DoaRawFilters,
    DoaRepairItem,
    DoaRepairsResponse,
    DoaSummary,
    DoaTrendItem,
)
from app.services.async_ttl_cache import AsyncTTLCache
from app.services.data_gateway_client import data_gateway
from app.services.scs_gateway import doa_declaration_date, scs_gateway

DOA_CACHE_TTL_SECONDS = 60.0
DOA_DASHBOARD_CACHE_TTL_SECONDS = 2 * 60 * 60.0
_DOA_SHIPMENTS_CACHE = AsyncTTLCache(max_entries=32)
_DOA_ORDER_CUSTOMERS_CACHE = AsyncTTLCache(max_entries=4096, copy_values=False)
_DOA_CUSTOMER_LOOKUP_LIMITS: WeakValueDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    WeakValueDictionary()
)
_DOA_SCS_CACHE = AsyncTTLCache(max_entries=32)
_DOA_SNAPSHOT_CACHE = AsyncTTLCache(max_entries=128)
_DOA_RAW_CACHE = AsyncTTLCache()
_SCS_SERVICE_ORDER_QUERY_MAX_BYTES = 4_096


def _gateway_latest_accepted_at(rows: list[dict[str, Any]]) -> datetime | None:
    values = []
    for row in rows:
        value = str(row.get("accepted_at") or "").strip().replace("/", "-")
        if not value:
            continue
        try:
            values.append(datetime.fromisoformat(value))
        except ValueError:
            continue
    return max(values, default=None)


def _repair_quantity(value: Any) -> float | None:
    text = str(value).strip().replace(",", "")
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", text):
        return None
    quantity = float(text)
    return quantity if math.isfinite(quantity) else None


def _rate(repairs: float, shipped: float) -> float | None:
    return round(repairs / shipped * 100, 2) if shipped else None


def _sales_order_key(value: Any) -> str:
    text = str(value or "").strip()
    return text.lstrip("0") or "0" if text.isdigit() else text


def _is_valid_hardware_replacement(change: dict[str, Any]) -> bool:
    return (
        bool(change.get("service_order"))
        and not bool(change.get("is_revoked"))
        and change.get("change_type") in {"换上", "换上-up"}
    )


def _is_valid_removed_part(change: dict[str, Any]) -> bool:
    return (
        bool(change.get("service_order"))
        and not bool(change.get("is_revoked"))
        and change.get("change_type") == "换下"
    )


def _replacement_defect_count(repair: dict[str, Any]) -> float:
    return repair["counted_repair_count"] if repair["has_change"] else 0.0


def _accepted_bounds(filters: DoaFilters) -> tuple[str, str]:
    starts = [value for value in (filters.dateFrom, filters.acceptedDateFrom) if value]
    ends = [value for value in (filters.dateTo, filters.acceptedDateTo) if value]
    return max(starts, default=""), min(ends, default="")


async def _shipment_batches(filters: DoaFilters) -> list[dict[str, Any]]:
    start, end = _accepted_bounds(filters)
    end = end or datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
    if start and end and start > end:
        return []
    return await _DOA_SHIPMENTS_CACHE.get_or_set(
        (start, end),
        lambda: data_gateway.kk_shipment_batches(date_from=start, date_to=end),
        ttl_seconds=DOA_CACHE_TTL_SECONDS,
    )


def _actual_shipments(
    batches: list[dict[str, Any]],
    customer_names: dict[str, str],
    order_customers: dict[str, frozenset[str]],
    sales_names: dict[str, str],
    delivery_names: dict[str, str],
) -> list[dict[str, Any]]:
    rows = []
    for batch in batches:
        order = _sales_order_key(batch["salesOrder"])
        customer_id = _sales_order_key(batch.get("customerId"))
        candidates = order_customers.get(order, frozenset())
        if not customer_id and len(candidates) == 1:
            customer_id = next(iter(candidates))
        original_id = str(batch.get("customerId") or "").strip() or customer_id
        customer = (
            str(batch.get("NAME_ZU") or "").strip()
            or delivery_names.get(order)
            or customer_names.get(order)
            or sales_names.get(order)
            or original_id
            or "未匹配客户"
        )
        rows.append(
            {
                "sales_order": batch["salesOrder"],
                "customer": customer,
                "customer_id": customer_id,
                "model": str(batch.get("model") or "").strip() or "未匹配机型",
                "shipped_date": batch["shipmentDate"],
                "shipped_count": batch["quantity"],
                "raw": batch,
            }
        )
    return rows


def _customer_names_by_order(repairs: list[dict[str, Any]]) -> dict[str, str]:
    names_by_order: dict[str, set[str]] = {}
    for repair in repairs:
        if repair.get("customer"):
            order = _sales_order_key(repair["sales_order"])
            names_by_order.setdefault(order, set()).add(repair["customer"])
    return {order: names.pop() for order, names in names_by_order.items() if len(names) == 1}


async def _add_local_kk_customer_names(
    batches: list[dict[str, Any]], repair_orders: set[str], end: str
) -> dict[str, frozenset[str]]:
    uri = get_settings().DOA_LOCAL_KK_MONGODB_URL
    unnamed = [batch for batch in batches if not batch.get("NAME_ZU")]
    orders = repair_orders | {batch["salesOrder"] for batch in unnamed}
    if not uri or not orders:
        return {}
    names_by_order: dict[str, set[str]] = {}
    names_by_batch: dict[tuple, set[str]] = {}
    client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=5000)
    try:
        collection = client.get_default_database()["sales_order_deliveries_kk_sap"]
        cursor = collection.aggregate([
            {"$match": {"VBELN": {"$in": sorted(orders)}, "NAME_ZU": {"$type": "string"},
                        "WADAT": {"$gt": "00000000"}}},
            {"$group": {"_id": {"order": "$VBELN", "delivery": "$VBELN_L", "item": "$POSNR",
                                "quantity": "$LFIMG", "day": {"$lte": ["$WADAT", end.replace("-", "")]}},
                        "names": {"$addToSet": {"$trim": {"input": "$NAME_ZU"}}}}},
        ], maxTimeMS=15000)
        async for row in cursor:
            key = row["_id"]
            order = key["order"]
            names = set(row["names"]) - {""}
            if order in repair_orders:
                names_by_order.setdefault(order, set()).update(names)
            quantity = _repair_quantity(key.get("quantity"))
            if key["day"] and quantity is not None and names:
                batch_key = (order, key.get("delivery"), key.get("item"), quantity)
                names_by_batch.setdefault(batch_key, set()).update(names)
    finally:
        client.close()
    for batch in unnamed:
        key = (batch["salesOrder"], batch.get("deliveryNumber"), batch.get("deliveryItem"), batch["quantity"])
        names = names_by_batch.get(key, set())
        if len(names) == 1:
            batch["NAME_ZU"] = next(iter(names))
    return {order: frozenset(names) for order, names in names_by_order.items()}


def _repair_date_in_range(day: str, start: str, end: str) -> bool:
    # Undated repairs are included in the date exception details.
    return not day or ((not start or day >= start) and (not end or day <= end))


async def _repair_order_customers(
    sales_orders: set[str],
) -> dict[str, tuple[frozenset[str], frozenset[str]]]:
    sorted_orders = sorted(sales_orders)
    loop = asyncio.get_running_loop()
    concurrency = _DOA_CUSTOMER_LOOKUP_LIMITS.get(loop)
    if concurrency is None:
        concurrency = _DOA_CUSTOMER_LOOKUP_LIMITS[loop] = asyncio.Semaphore(6)

    async def lookup(order: str) -> tuple[frozenset[str], frozenset[str]]:
        async def load() -> tuple[frozenset[str], frozenset[str]]:
            async with concurrency:
                rows = await data_gateway.all_pages(
                    "GET",
                    "/api/kk-sales-order-deliveries",
                    filters={"salesOrder": order},
                    page_concurrency=1,
                )
            matching = [
                row for row in rows if _sales_order_key(row.get("VBELN")) == order and row.get("WADAT")
            ]
            return (
                frozenset(filter(None, (_sales_order_key(row.get("KUNNR")) for row in matching))),
                frozenset(filter(None, (str(row.get("NAME_ZU") or "").strip() for row in matching))),
            )

        return await _DOA_ORDER_CUSTOMERS_CACHE.get_or_set(
            order,
            load,
            ttl_seconds=DOA_CACHE_TTL_SECONDS,
        )

    return dict(
        zip(
            sorted_orders,
            await asyncio.gather(*(lookup(order) for order in sorted_orders)),
            strict=True,
        )
    )


def _selected_orders(orders: list[dict[str, Any]], filters: DoaFilters) -> list[dict[str, Any]]:
    start, end = _accepted_bounds(filters)
    customers = set(filters.customers or ([filters.customer] if filters.customer else []))
    customer_ids = {
        _sales_order_key(value)
        for value in filters.customerIds or ([filters.customerId] if filters.customerId else [])
    }
    models = set(filters.models or ([filters.model] if filters.model else []))
    return [
        row
        for row in orders
        if (not start or (row["shipped_date"] and row["shipped_date"] >= start))
        and (not end or (row["shipped_date"] and row["shipped_date"] <= end))
        and (not customers or (row["customer"] or "未填写") in customers)
        and (not customer_ids or _sales_order_key(row["customer_id"]) in customer_ids)
        and (not models or (row["model"] or "未填写") in models)
    ]


def _valid_doa(item: dict[str, Any]) -> bool:
    quantity = item.get("repair_count")
    return (
        str(item.get("sales_order") or "").strip().upper().startswith("XNC")
        and item.get("judgment") == "是"
        and item.get("status") != "待受理"
        and _repair_quantity(quantity) is not None
    )


async def _doa_eligible_rows() -> list[dict[str, Any]]:
    async def load():
        eligible = []
        for row in await scs_gateway.all("SCS_DOA", judgment="是"):
            if _valid_doa(row):
                day = doa_declaration_date(str(row.get("doa_code") or ""))
                eligible.append({**row, "declaration_date": day.isoformat() if day else ""})
        return eligible

    return await _DOA_SCS_CACHE.get_or_set("repairs", load, ttl_seconds=DOA_CACHE_TTL_SECONDS)


def _service_order_batches(
    eligible: list[dict[str, Any]], start: str, end: str
) -> list[str] | None:
    orders = sorted(
        {
            row["service_order"]
            for row in eligible
            if row["service_order"] and _repair_date_in_range(row["declaration_date"], start, end)
        }
    )
    batches = []
    batch = []
    query_size = len("serviceOrder=")
    for order in orders:
        order_size = len(urlencode({"": order})) - 1
        if (
            "," in order
            or "，" in order
            or order_size + len("serviceOrder=") > _SCS_SERVICE_ORDER_QUERY_MAX_BYTES
        ):
            return None
        if batch and query_size + 3 + order_size > _SCS_SERVICE_ORDER_QUERY_MAX_BYTES:
            batches.append(",".join(batch))
            batch = []
            query_size = len("serviceOrder=")
        query_size += order_size + (3 if batch else 0)
        batch.append(order)
    if batch:
        batches.append(",".join(batch))
    return batches


async def _doa_changes(service_orders: str | None) -> list[dict[str, Any]]:
    if service_orders == "":
        return []
    filters = {"company5000": "true"}
    if service_orders is not None:
        filters["serviceOrder"] = service_orders
    return await _DOA_SCS_CACHE.get_or_set(
        ("changes", service_orders),
        lambda: scs_gateway.all("SCS_CHANGE", **filters),
        ttl_seconds=DOA_CACHE_TTL_SECONDS,
    )


def _join_unique(values: Iterable[Any], sep: str = "；") -> str:
    seen: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if text and text not in seen:
            seen.append(text)
    return sep.join(seen)


def _match_service_changes(records: list[dict[str, Any]], host_sn: str) -> list[dict[str, Any]]:
    if not records or not host_sn:
        return records
    matched = [row for row in records if str(row.get("part_sn") or "").strip() == host_sn]
    return matched or records


def _build_doa_repairs(
    eligible: list[dict[str, Any]],
    changes: list[dict[str, Any]],
    filters: DoaFilters,
    order_customers: dict[str, frozenset[str]],
    customer_names: dict[str, str],
    sales_names: dict[str, str],
    delivery_names: dict[str, str],
) -> list[dict[str, Any]]:
    ups_by_service: dict[str, list[dict[str, Any]]] = {}
    removed_by_service: dict[str, list[dict[str, Any]]] = {}
    for change in changes:
        service_order = str(change.get("service_order") or "").strip()
        if not service_order:
            continue
        if _is_valid_hardware_replacement(change):
            ups_by_service.setdefault(service_order, []).append(change)
        if _is_valid_removed_part(change):
            removed_by_service.setdefault(service_order, []).append(change)
    start, end = _accepted_bounds(filters)
    rows = []
    first_by_device: dict[tuple[str, str, str], dict[str, Any]] = {}
    for item in eligible:
        sales_order_key = _sales_order_key(item["sales_order"])
        ids = order_customers.get(sales_order_key, frozenset())
        customer_id = next(iter(ids)) if len(ids) == 1 else ""
        customer = (
            delivery_names.get(sales_order_key)
            or item.get("customer")
            or customer_names.get(sales_order_key)
            or sales_names.get(sales_order_key)
            or customer_id
            or "未匹配客户"
        )
        model = str(item.get("host_model") or "").strip() or "未匹配机型"
        declaration_date = item["declaration_date"]
        quantity = _repair_quantity(item["repair_count"])
        service_order = str(item.get("service_order") or "").strip()
        host_sn = str(item.get("host_sn") or "").strip()
        matched_removed = _match_service_changes(
            removed_by_service.get(service_order, []), host_sn
        )
        matched_ups = _match_service_changes(ups_by_service.get(service_order, []), host_sn)
        raw = item.get("raw") if isinstance(item.get("raw"), dict) else {}
        defect_phenomenon = (
            str(item.get("detail_problem") or "").strip()
            or str(raw.get("detail_problem") or "").strip()
            or str(item.get("problem_conclusion") or "").strip()
            or str(raw.get("problem_conclusion") or "").strip()
            or str(item.get("review_name") or "").strip()
            or str(raw.get("review_name") or "").strip()
        )
        removed_part_pn = _join_unique(change.get("part_number") for change in matched_removed)
        removed_part_desc = _join_unique(change.get("part_name") for change in matched_removed)
        repair_person = (
            _join_unique(change.get("operator") for change in matched_removed)
            or _join_unique(change.get("operator") for change in matched_ups)
            or str(item.get("engineer") or "").strip()
            or str(raw.get("engineer_uid") or "").strip()
        )
        row = {
            "id": item["id"],
            "doa_code": str(item.get("doa_code") or ""),
            "sales_order": item["sales_order"],
            "material_serial": item["host_sn"] or item["part_sn"],
            "accepted_at": item["accepted_at"],
            "declaration_date": declaration_date,
            "customer": customer,
            "customer_id": customer_id,
            "model": model,
            "service_order": service_order,
            "repair_count": quantity,
            "counted_repair_count": quantity if declaration_date else 0.0,
            "remark": "",
            "defect_phenomenon": defect_phenomenon,
            "removed_part_pn": removed_part_pn,
            "removed_part_desc": removed_part_desc,
            "repair_person": repair_person,
            "missing_quantity": item["repair_count"] in (None, ""),
            "has_change": service_order in ups_by_service,
            "data": item["raw"],
        }
        if (
            declaration_date
            and item.get("doa_type") == "整机DOA"
            and all((item["service_order"], item["host_sn"]))
        ):
            key = (sales_order_key, item["service_order"], item["host_sn"])
            first = first_by_device.get(key)
            if first is not None:
                first["remark"] = row["remark"] = "有多起报修"
            if first is None or (row["doa_code"], row["id"]) < (first["doa_code"], first["id"]):
                first_by_device[key] = row
                if first is not None:
                    first["counted_repair_count"] = 0.0
            else:
                row["counted_repair_count"] = 0.0
        # Process all declarations for duplicate detection, then keep rows used by this snapshot.
        if _repair_date_in_range(declaration_date, start, end):
            rows.append(row)
    return rows


async def _load_doa_snapshot(
    filters: DoaFilters,
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    started = perf_counter()
    timings: dict[str, float] = {}

    async def timed(source: str, load: Awaitable[list[dict[str, Any]]]) -> list[dict[str, Any]]:
        before = perf_counter()
        rows = await load
        timings[source] = (perf_counter() - before) * 1000
        return rows

    start, end = _accepted_bounds(filters)
    eligible_task = asyncio.create_task(timed("scs_doa", _doa_eligible_rows()))
    change_scope = "all"

    async def load_changes():
        nonlocal change_scope
        batches = _service_order_batches(await eligible_task, start, end)
        if batches is None:
            return await _doa_changes(None)
        change_scope = "service_order" if batches else "empty"
        changes = []
        for batch in batches:
            allowed = set(batch.split(","))
            changes.extend(
                row for row in await _doa_changes(batch) if row["service_order"] in allowed
            )
        return changes

    shipments_task = asyncio.create_task(timed("shipments", _shipment_batches(filters)))

    async def load_order_customers():
        repair_orders = {
            _sales_order_key(row["sales_order"])
            for row in await eligible_task
            if _repair_date_in_range(row["declaration_date"], start, end)
        }
        return await _repair_order_customers(repair_orders)

    async def load_missing_shipment_customers():
        missing_orders = {
            _sales_order_key(batch["salesOrder"])
            for batch in await shipments_task
            if not _sales_order_key(batch.get("customerId"))
        }
        return await _repair_order_customers(missing_orders)

    eligible, changes, batches, order_customers, shipment_customers = await asyncio.gather(
        eligible_task,
        timed("scs_change", load_changes()),
        shipments_task,
        timed("order_customers", load_order_customers()),
        timed("shipment_customers", load_missing_shipment_customers()),
    )
    order_customers.update(shipment_customers)
    customer_ids = {order: ids for order, (ids, _) in order_customers.items()}
    delivery_candidates = {order: names for order, (_, names) in order_customers.items()}
    if get_settings().DOA_LOCAL_KK_MONGODB_URL:
        repair_orders = {
            _sales_order_key(row["sales_order"])
            for row in eligible
            if _repair_date_in_range(row["declaration_date"], start, end)
        }
        shipment_end = end or datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
        for order, names in (await _add_local_kk_customer_names(batches, repair_orders, shipment_end)).items():
            delivery_candidates[order] = delivery_candidates.get(order, frozenset()) | names
    sources_done = perf_counter()
    change_count = len(changes)
    service_orders = {row["service_order"] for row in eligible}
    changes = [change for change in changes if change["service_order"] in service_orders]
    customer_names = _customer_names_by_order(eligible)
    for batch in batches:
        order = _sales_order_key(batch["salesOrder"])
        customer_id = _sales_order_key(batch.get("customerId"))
        if order in customer_ids and customer_id:
            customer_ids[order] |= {customer_id}
        name = str(batch.get("NAME_ZU") or "").strip()
        if name:
            delivery_candidates[order] = delivery_candidates.get(order, frozenset()) | {name}
    delivery_names = {
        order: next(iter(names)) for order, names in delivery_candidates.items() if len(names) == 1
    }
    fallback_orders = {
        _sales_order_key(batch["salesOrder"])
        for batch in batches
        if not str(batch.get("NAME_ZU") or "").strip()
    } | {
        _sales_order_key(row["sales_order"])
        for row in eligible
        if not row.get("customer")
        and _sales_order_key(row["sales_order"]) not in delivery_names
        and _repair_date_in_range(row["declaration_date"], start, end)
    }
    fallback_orders.difference_update(customer_names)
    fallback_orders.difference_update(delivery_names)
    sales_names = {}
    if fallback_orders:
        candidates: dict[str, set[str]] = {}
        for row in await data_gateway.all_orders():
            raw = row.get("raw") or row
            data = raw.get("data") or raw
            order = _sales_order_key(data.get("VBELN") or row.get("salesOrder"))
            name = str(data.get("NAME1_ZU") or row.get("finalUser") or "").strip()
            if order in fallback_orders and name:
                candidates.setdefault(order, set()).add(name)
        sales_names = {order: names.pop() for order, names in candidates.items() if len(names) == 1}
    shipments = _actual_shipments(batches, customer_names, customer_ids, sales_names, delivery_names)
    repairs = _build_doa_repairs(
        eligible, changes, filters, customer_ids, customer_names, sales_names, delivery_names
    )
    finished = perf_counter()
    log_info(
        f"DOA snapshot "
        f"eligible_doa={len(eligible)} scs_doa_ms={timings['scs_doa']:.1f} "
        f"changes={change_count} change_scope={change_scope} scs_change_ms={timings['scs_change']:.1f} "
        f"shipments={len(batches)} shipments_ms={timings['shipments']:.1f} "
        f"order_customers_ms={timings['order_customers']:.1f} "
        f"repairs={len(repairs)} build_ms={(finished - sources_done) * 1000:.1f} "
        f"elapsed_ms={(finished - started) * 1000:.1f}"
    )
    return shipments, eligible, repairs, changes


async def _doa_snapshot(
    filters: DoaFilters,
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]],
]:
    snapshot, _ = await _doa_snapshot_with_expiry(filters)
    return snapshot


async def _doa_snapshot_with_expiry(filters: DoaFilters):
    async def load():
        snapshot = await _load_doa_snapshot(filters)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=DOA_DASHBOARD_CACHE_TTL_SECONDS)
        return snapshot, expires_at

    # Customer, model and granularity filters are applied to the date snapshot.
    return await _DOA_SNAPSHOT_CACHE.get_or_set(
        _accepted_bounds(filters),
        load,
        ttl_seconds=DOA_DASHBOARD_CACHE_TTL_SECONDS,
    )


async def _doa_gateway_repairs(filters: DoaFilters) -> list[dict[str, Any]]:
    _, _, repairs, _ = await _doa_snapshot(filters)
    return repairs


def _filter_dated_repairs(
    rows: list[dict[str, Any]], filters: DoaFilters, *, unmatched: bool = False
) -> list[dict[str, Any]]:
    start, end = _accepted_bounds(filters)
    customers = set(filters.customers or ([filters.customer] if filters.customer else []))
    customer_ids = {
        _sales_order_key(value)
        for value in filters.customerIds or ([filters.customerId] if filters.customerId else [])
    }
    rows = [
        row
        for row in rows
        if (not customers or row["customer"] in customers)
        and (not customer_ids or row["customer_id"] in customer_ids)
    ]
    models = set(filters.models or ([filters.model] if filters.model else []))
    if models:
        rows = [row for row in rows if row["model"] in models]
    if unmatched:
        return [row for row in rows if not row["declaration_date"]]
    return [
        row
        for row in rows
        if row["declaration_date"]
        and (not start or row["declaration_date"] >= start)
        and (not end or row["declaration_date"] <= end)
    ]


async def build_doa_dashboard(filters: DoaFilters) -> DoaDashboardResponse:
    return await _build_doa_dashboard(filters)


async def _build_doa_dashboard(filters: DoaFilters) -> DoaDashboardResponse:
    (
        orders,
        eligible_rows,
        all_repairs,
        changes,
    ), cache_expires_at = await _doa_snapshot_with_expiry(filters)
    repairs = _filter_dated_repairs(all_repairs, filters)
    invalid_dates = _filter_dated_repairs(all_repairs, filters, unmatched=True)
    selected_orders = _selected_orders(orders, filters)
    model_sources = selected_orders + repairs
    if filters.model or filters.models:
        without_model = filters.model_copy(update={"model": "", "models": []})
        model_sources = _selected_orders(orders, without_model) + _filter_dated_repairs(
            all_repairs, without_model
        )
    shipped = sum(item["shipped_count"] for item in selected_orders)
    repair_count = sum(item["counted_repair_count"] for item in repairs)
    replacement_count = sum(_replacement_defect_count(item) for item in repairs)
    replacement_record_count = sum(1 for item in repairs if item["has_change"])
    selected_service_orders = {
        item["service_order"] for item in repairs if item["service_order"]
    }
    removed_parts = [
        change
        for change in changes
        if _is_valid_removed_part(change) and change["service_order"] in selected_service_orders
    ]

    def part_counts(field: str) -> list[DoaPartCount]:
        counts: dict[str, int] = {}
        for change in removed_parts:
            key = str(change.get(field) or "").strip() or "未填写"
            counts[key] = counts.get(key, 0) + 1
        return [
            DoaPartCount(key=key, count=count)
            for key, count in sorted(counts.items(), key=lambda item: (-item[1], item[0]))
        ]

    granularity = filters.timeGranularity

    def period(value: Any) -> str:
        text = str(value or "")
        return text[:4] if granularity == "year" else text if granularity == "day" else text[:7]

    dimension_totals: dict[str, dict[str, list[float]]] = {
        "customer": {},
        "model": {},
    }
    for field, totals in dimension_totals.items():
        for item in selected_orders:
            key = str(item.get(field) or "未填写")
            values = totals.setdefault(key, [0.0, 0.0, 0.0])
            values[0] += item["shipped_count"]
        for item in repairs:
            key = str(item.get(field) or "未填写")
            values = totals.setdefault(key, [0.0, 0.0, 0.0])
            values[1] += item["counted_repair_count"]
            values[2] += _replacement_defect_count(item)

    def dimensions(field: str) -> list[DoaDimensionItem]:
        result = []
        for key, (sent, fault, replacement) in sorted(dimension_totals[field].items()):
            result.append(
                DoaDimensionItem(
                    key=key,
                    shippedCount=sent,
                    repairCount=fault,
                    repairRate=_rate(fault, sent),
                    replacementCount=replacement,
                    replacementRate=_rate(replacement, sent),
                )
            )
        return result

    trend_totals: dict[str, list[Any]] = {}
    for item in selected_orders:
        key = period(item.get("shipped_date"))
        if key:
            totals = trend_totals.setdefault(key, [0.0, 0.0, 0.0, set()])
            totals[0] += item["shipped_count"]
    for item in repairs:
        key = period(item.get("declaration_date"))
        if key:
            totals = trend_totals.setdefault(key, [0.0, 0.0, 0.0, set()])
            totals[1] += item["counted_repair_count"]
            totals[2] += _replacement_defect_count(item)
            if item.get("material_serial"):
                totals[3].add(item["material_serial"])

    trend = []
    for key, (sent, faults_count, replacement, serials) in sorted(trend_totals.items()):
        trend.append(
            DoaTrendItem(
                period=key,
                shippedCount=sent,
                repairCount=faults_count,
                repairServerCount=len(serials),
                repairRate=_rate(faults_count, sent),
                replacementCount=replacement,
                replacementRate=_rate(replacement, sent),
            )
        )
    return DoaDashboardResponse(
        filters=filters,
        cacheExpiresAt=cache_expires_at,
        summary=DoaSummary(
            shippedCount=shipped,
            repairCount=repair_count,
            repairRate=_rate(repair_count, shipped),
            replacementCount=replacement_count,
            replacementRate=_rate(replacement_count, shipped),
            replacementRecordCount=replacement_record_count,
            matchedRepairRecords=len(repairs),
            excludedRepairRecords=0,
            missingQuantityRecords=sum(1 for item in repairs if item["missing_quantity"]),
            invalidDeclarationDateRecords=len(invalid_dates),
            invalidDeclarationDateQuantity=sum(item["repair_count"] for item in invalid_dates),
            latestDataAt=_gateway_latest_accepted_at(eligible_rows),
        ),
        trend=trend,
        byCustomer=dimensions("customer"),
        byModel=dimensions("model"),
        removedPartTypes=part_counts("part_name"),
        removedPartNumbers=part_counts("part_number"),
        customerOptions=sorted(
            {row["customer"] for row in orders + all_repairs if row["customer"]}
        ),
        modelOptions=sorted({row["model"] or "未填写" for row in model_sources}),
    )


async def get_doa_audit(filters: DoaFilters) -> dict[str, Any]:
    orders, eligible, all_repairs, changes = await _doa_snapshot(filters)
    repairs = _filter_dated_repairs(all_repairs, filters)
    audit_rows = [
        {
            "matchStatus": "有效",
            "salesOrder": row["sales_order"],
            "id": row["id"],
            "doaCode": row["doa_code"],
            "acceptedAt": row["accepted_at"],
            "declarationDate": row["declaration_date"],
            "repairCount": row["repair_count"],
            "countedRepairCount": row["counted_repair_count"],
            "remark": row["remark"],
            "raw": row["data"],
        }
        for row in repairs
    ]
    selected_orders = [order["raw"] for order in _selected_orders(orders, filters)]
    audit_ids = {row["id"] for row in audit_rows}
    service_orders = {
        row["service_order"] for row in eligible if row["id"] in audit_ids and row["service_order"]
    }
    return {
        "repairs": audit_rows,
        "orders": selected_orders,
        "changes": [row["raw"] for row in changes if row["service_order"] in service_orders],
    }


def _matches_repair_keyword(row: dict[str, Any], keyword: str) -> bool:
    needle = keyword.strip().lower()
    if not needle:
        return True
    haystack = " ".join(
        str(row.get(field) or "")
        for field in (
            "doa_code",
            "id",
            "sales_order",
            "material_serial",
            "service_order",
            "customer",
            "model",
            "defect_phenomenon",
            "removed_part_pn",
            "removed_part_desc",
            "repair_person",
            "remark",
        )
    ).lower()
    return needle in haystack


async def get_doa_repairs(
    filters: DoaFilters,
    page: int,
    limit: int,
    replacement_only: bool = False,
    unmatched_only: bool = False,
    keyword: str | None = None,
    has_change: bool | None = None,
    duplicate_only: bool = False,
) -> DoaRepairsResponse:
    rows = _filter_dated_repairs(
        await _doa_gateway_repairs(filters), filters, unmatched=unmatched_only
    )
    if replacement_only:
        rows = [row for row in rows if row["has_change"]]
    elif has_change is not None:
        rows = [row for row in rows if bool(row["has_change"]) is has_change]
    if duplicate_only:
        rows = [row for row in rows if bool(row.get("remark"))]
    if keyword and keyword.strip():
        rows = [row for row in rows if _matches_repair_keyword(row, keyword)]
    total = len(rows)
    selected = rows[(page - 1) * limit : page * limit]
    return DoaRepairsResponse(
        items=[
            DoaRepairItem(
                id=row["id"],
                doaCode=row["doa_code"],
                salesOrder=str(row.get("sales_order") or ""),
                materialSerial=str(row.get("material_serial") or ""),
                acceptedAt=str(row.get("accepted_at") or ""),
                declarationDate=row["declaration_date"],
                customer=str(row.get("customer") or ""),
                customerId=str(row.get("customer_id") or ""),
                model=str(row.get("model") or ""),
                repairCount=float(row.get("repair_count") or 0),
                countedRepairCount=row["counted_repair_count"],
                remark=row["remark"],
                defectPhenomenon=str(row.get("defect_phenomenon") or ""),
                removedPartPn=str(row.get("removed_part_pn") or ""),
                removedPartDesc=str(row.get("removed_part_desc") or ""),
                repairPerson=str(row.get("repair_person") or ""),
                hasChange=bool(row.get("has_change")),
                missingQuantity=row["missing_quantity"],
                data=row.get("data") or {},
            )
            for row in selected
        ],
        total=total,
        totalRepairCount=sum(row["repair_count"] for row in rows),
        page=page,
        limit=limit,
        has_more=page * limit < total,
    )


async def get_doa_orders(filters: DoaFilters, page: int, limit: int) -> dict[str, Any]:
    orders, _, _, _ = await _doa_snapshot(filters)
    rows = _selected_orders(orders, filters)
    selected = rows[(page - 1) * limit : page * limit]
    return {
        "items": [
            {
                "salesOrder": row["sales_order"],
                "deliveryNumber": row["raw"].get("deliveryNumber", ""),
                "deliveryItem": row["raw"].get("deliveryItem", ""),
                "materialNumber": row["raw"].get("materialNumber", ""),
                "customer": row["customer"],
                "customerId": row["customer_id"],
                "model": row["model"],
                "shipmentDate": row["shipped_date"],
                "quantity": row["shipped_count"],
            }
            for row in selected
        ],
        "total": len(rows),
        "totalQuantity": sum(row["shipped_count"] for row in rows),
        "page": page,
        "limit": limit,
    }


async def get_doa_options() -> dict[str, list[str]]:
    normalized = await _doa_eligible_rows()
    return {
        "customers": sorted({row["customer"] for row in normalized if row["customer"]}),
        "customerIds": [],
        "models": sorted({row["host_model"] for row in normalized if row.get("host_model")}),
    }


def _matches_raw_gateway(item: dict[str, Any], filters: DoaRawFilters) -> bool:
    fields = " ".join(
        str(item.get(key) or "")
        for key in ("service_order", "sales_order", "host_sn", "part_sn", "customer", "product")
    ).lower()
    for value in (
        filters.keyword,
        filters.serviceNumber,
        filters.salesOrder,
        filters.serialNumber,
        filters.customer,
        filters.product,
    ):
        if value and str(value).lower() not in fields:
            return False
    if filters.doaType and item["doa_type"] != filters.doaType:
        return False
    if filters.judgment and item["judgment"] != filters.judgment:
        return False
    return not filters.processingStatus or item["status"] == filters.processingStatus


def _raw_gateway_item(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": item["id"],
        "data": {
            "服务单号": item["service_order"],
            "销售订单号": item["sales_order"],
            "曙光S/N": item["host_sn"],
            "备件S/N": item["part_sn"],
            "客户全称": item["customer"],
            "产品/备件名称": item["product"],
            "DOA类型": item["doa_type"],
            "判定结果": item["judgment"],
            "处理状态": item["status"],
            "问题批次数量": item["repair_count"],
            "受理时间": item["accepted_at"],
        },
        "source": "data_gateway",
    }


async def _load_doa_raw(filters: DoaRawFilters) -> list[dict[str, Any]]:
    rows = await scs_gateway.all(
        "SCS_DOA",
        company5000="true",
        doaType=filters.doaType or "",
        status=filters.processingStatus or "",
        judgment=filters.judgment or "",
        acceptedDateFrom=filters.acceptedDateFrom or "",
        acceptedDateTo=filters.acceptedDateTo or "",
    )
    rows = [item for item in rows if _matches_raw_gateway(item, filters)]
    rows.sort(key=lambda item: (item["accepted_at"], item["id"]), reverse=True)
    return rows


async def get_doa_raw(
    page: int = 1, limit: int = 50, filters: DoaRawFilters | None = None
) -> dict[str, Any]:
    filters = filters or DoaRawFilters()
    rows = await _DOA_RAW_CACHE.get_or_set(
        filters.model_dump_json(),
        lambda: _load_doa_raw(filters),
        ttl_seconds=DOA_CACHE_TTL_SECONDS,
    )
    total = len(rows)
    selected = rows[(page - 1) * limit : page * limit]

    def counts(field: str) -> list[dict[str, Any]]:
        values: dict[str, int] = {}
        for item in rows:
            key = str(item.get(field) or "未填写")
            values[key] = values.get(key, 0) + 1
        return [
            {"key": key, "count": count}
            for key, count in sorted(values.items(), key=lambda pair: (-pair[1], pair[0]))
        ]

    return {
        "summary": {
            "total": total,
            "judgmentYes": sum(item["judgment"] == "是" for item in rows),
            "judgmentNo": sum(item["judgment"] == "否" for item in rows),
            "latestAcceptedAt": rows[0]["accepted_at"] if rows else None,
        },
        "trend": [],
        "byType": counts("doa_type"),
        "byProcessingStatus": counts("status"),
        "items": [_raw_gateway_item(item) for item in selected],
        "pagination": {
            "page": page,
            "limit": limit,
            "total": total,
            "hasMore": page * limit < total,
        },
    }
