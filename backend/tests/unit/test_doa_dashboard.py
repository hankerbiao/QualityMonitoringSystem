from app.api.doa import _filters
from app.schemas.doa import DoaFilters
from app.services import doa_service
from tests.unit.doa_shipment_fixtures import mock_kk_batches  # noqa: F401


def shipment(
    sales_order: str,
    quantity: int,
    date: str,
    *,
    company_5000: bool = True,
    customer: str = "客户A",
    customer_id: str = "",
    model: str = "M1",
):
    return {
        "salesOrder": sales_order,
        "shipmentQuantity": quantity,
        "shipmentDate": date,
        "orderQuantity": quantity,
        "plannedStartDate": date,
        "is5000Company": company_5000,
        "finalUser": customer,
        "productionModel": model,
        "customerId": customer_id,
    }


def doa(
    record_id: str,
    sales_order: str,
    judgment: str,
    repair_count: int,
):
    return {
        "id": record_id,
        "sales_order": sales_order,
        "judgment": judgment,
        "repair_count": repair_count,
        "accepted_at": "2026-09-02",
        "doa_code": "KX202609150001",
        "service_order": record_id,
        "host_sn": f"SN-{record_id}",
        "part_sn": "",
        "product": "M1",
        "raw": {},
    }


async def test_dashboard_filters_multiple_customers_and_models(monkeypatch):
    async def all_orders(**_filters):
        return [
            shipment("1", 10, "2026-09-01", customer="A", model="M1"),
            shipment("2", 20, "2026-09-01", customer="B", model="M2"),
            shipment("3", 30, "2026-09-01", customer="C", model="M1"),
            shipment("4", 40, "2026-09-01", customer="A", model="M3"),
        ]

    async def all_rows(view_id, **_filters):
        return (
            [
                {**doa(str(i), str(i), "是", i), "product": {1: "M1", 2: "M2", 3: "M1", 4: "M3"}[i]}
                for i in range(1, 5)
            ]
            if view_id == "SCS_DOA"
            else []
        )

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    filters = _filters(customers=["B", "A", "A"], models=["M2", "M1"])
    result = await doa_service._build_doa_dashboard(filters)
    repairs = await doa_service.get_doa_repairs(filters, 1, 50)

    assert filters.customers == ["A", "B"]
    assert result.summary.shippedCount == 30
    assert result.summary.repairCount == 3
    assert {item.salesOrder for item in repairs.items} == {"1", "2"}


async def test_dashboard_filters_customer_ids_and_exposes_options(monkeypatch):
    async def all_orders(**_filters):
        return [
            shipment("1", 10, "2026-09-01", customer="A", customer_id="C1"),
            shipment("2", 20, "2026-09-01", customer="B", customer_id="C2"),
        ]

    async def all_rows(view_id, **_filters):
        return [doa("one", "1", "是", 2), doa("two", "2", "是", 3)] if view_id == "SCS_DOA" else []

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    filters = _filters(customerIds=["C2"])
    result = await doa_service._build_doa_dashboard(filters)
    options = await doa_service.get_doa_options()

    assert result.summary.shippedCount == 20
    assert result.summary.repairCount == 3
    assert options["customerIds"] == ["C1", "C2"]


async def test_unfilled_dimension_drilldown_matches_ranking(monkeypatch):
    async def all_orders(**_filters):
        return [
            shipment("1", 10, "2026-09-01", customer="", model=""),
            shipment("2", 20, "2026-09-01", customer="A", model="M1"),
        ]

    async def all_rows(view_id, **_filters):
        return (
            [{**doa("one", "1", "是", 2), "product": ""}, doa("two", "2", "是", 3)]
            if view_id == "SCS_DOA"
            else []
        )

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    dashboard = await doa_service._build_doa_dashboard(DoaFilters())
    for dimension in ("customers", "models"):
        key = "未填写" if dimension == "customers" else "未匹配机型"
        filters = DoaFilters(**{dimension: [key]})
        repairs = await doa_service.get_doa_repairs(filters, 1, 50)
        ranking = dashboard.byCustomer if dimension == "customers" else dashboard.byModel
        unfilled = next(item for item in ranking if item.key == key)
        assert repairs.totalRepairCount == unfilled.repairCount == 2
        assert [item.salesOrder for item in repairs.items] == ["1"]


async def test_doa_snapshot_reuses_date_range_and_expires_after_two_hours(monkeypatch):
    from app.services import async_ttl_cache

    now = [100.0]
    calls = []

    async def load(filters):
        calls.append(filters.dateFrom)
        return [], [], [], []

    monkeypatch.setattr(async_ttl_cache.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service, "_load_doa_snapshot", load)
    filters = DoaFilters(dateFrom="2026-11-01", customer="A")
    await doa_service._doa_snapshot(filters)
    await doa_service._doa_snapshot(filters.model_copy(update={"customer": "B"}))
    await doa_service._doa_snapshot(filters.model_copy(update={"dateFrom": "2026-11-02"}))
    now[0] += 7199
    await doa_service._doa_snapshot(filters)
    assert calls == ["2026-11-01", "2026-11-02"]
    now[0] += 1
    await doa_service._doa_snapshot(filters)
    assert calls == ["2026-11-01", "2026-11-02", "2026-11-01"]


async def test_dashboard_reuses_orders_and_shipments_across_filter_changes(monkeypatch):
    calls = 0
    shipment_queries = []
    load_shipments = doa_service.data_gateway.kk_shipment_batches

    async def shipment_batches(**filters):
        shipment_queries.append(filters)
        return await load_shipments(**filters)

    async def all_orders(**_filters):
        nonlocal calls
        calls += 1
        return [shipment("1", 20, "2026-09-01", customer="A")]

    async def all_rows(view_id, **_filters):
        return [doa("one", "1", "是", 2)] if view_id == "SCS_DOA" else []

    monkeypatch.setattr(doa_service, "_DOA_SHIPMENTS_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.data_gateway, "kk_shipment_batches", shipment_batches)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")
    first = await doa_service._build_doa_dashboard(filters.model_copy(update={"customer": "A"}))
    second = await doa_service._build_doa_dashboard(
        filters.model_copy(update={"customer": "B", "timeGranularity": "day"})
    )
    third = await doa_service._build_doa_dashboard(
        filters.model_copy(update={"dateFrom": "2026-09-02"})
    )

    assert first.summary.shippedCount == 20
    assert second.summary.shippedCount == 0
    assert third.summary.shippedCount == 0
    assert calls == 1
    assert shipment_queries == [
        {"date_from": "2026-09-01", "date_to": "2026-09-30"},
        {"date_from": "2026-09-02", "date_to": "2026-09-30"},
    ]


async def test_dashboard_and_repairs_share_one_doa_snapshot(monkeypatch):
    calls = {"orders": 0, "doa": 0, "changes": 0}

    async def all_orders(**_filters):
        calls["orders"] += 1
        return [shipment("1", 20, "2026-09-01", customer="A")]

    async def all_rows(view_id, **_filters):
        calls["doa" if view_id == "SCS_DOA" else "changes"] += 1
        return [doa("one", "1", "是", 2)] if view_id == "SCS_DOA" else []

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    filters = DoaFilters()
    await doa_service._build_doa_dashboard(filters)
    await doa_service.get_doa_repairs(filters, 1, 50)

    assert calls == {"orders": 1, "doa": 1, "changes": 1}


async def test_snapshot_keeps_only_orders_and_changes_relevant_to_eligible_repairs(monkeypatch):
    async def all_orders(**_filters):
        return [
            shipment("0001", 10, "2026-09-01"),
            shipment("1", 20, "2026-09-01"),
            shipment("2", 30, "2026-09-01"),
        ]

    async def all_rows(view_id, **_filters):
        if view_id == "SCS_DOA":
            return [doa("one", "1", "是", 2), doa("missing", "404", "是", 1)]
        return [
            {"service_order": "one", "change_type": "换上", "is_revoked": False, "raw": {}},
            {"service_order": "other", "change_type": "换上", "is_revoked": False, "raw": {}},
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    orders, _, repairs, changes = await doa_service._load_doa_snapshot(DoaFilters())

    assert [order["sales_order"] for order in orders] == ["0001", "1", "2"]
    assert [change["service_order"] for change in changes] == ["one"]
    assert repairs[0]["has_change"] is True


async def test_dashboard_uses_matched_order_quantities_once_per_period(monkeypatch):
    async def all_orders(**_filters):
        return [
            {
                "salesOrder": "0001",
                "orderQuantity": 60,
                "productionModel": "M1",
                "finalUser": "A",
                "plannedStartDate": "2026-09-01",
                "shipmentDate": "2026-09-01",
                "shipmentQuantity": 60,
            },
            {
                "salesOrder": "0001",
                "orderQuantity": 40,
                "productionModel": "M1",
                "finalUser": "A",
                "plannedStartDate": "2026-09-01",
                "shipmentDate": "2026-09-01",
                "shipmentQuantity": 40,
            },
            {
                "salesOrder": "9999",
                "orderQuantity": 500,
                "productionModel": "M2",
                "plannedStartDate": "2026-10-01",
                "shipmentDate": "2026-10-01",
                "shipmentQuantity": 500,
            },
        ]

    async def all_rows(view_id, **_filters):
        if view_id != "SCS_DOA":
            return []
        first = doa("one", "1", "是", 2)
        second = doa("two", "0001", "是", 3)
        third = doa("three", "1", "是", 1)
        third["accepted_at"] = "2026-10-02"
        third["doa_code"] = "KX202610020001"
        return [first, second, third, doa("missing", "404", "是", 7)]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    result = await doa_service._build_doa_dashboard(DoaFilters(timeGranularity="month"))
    assert result.summary.shippedCount == 600
    assert result.summary.repairCount == 13
    assert result.summary.repairRate == 2.17
    assert result.summary.unmatchedRepairRecords == 1
    assert [(row.period, row.shippedCount, row.repairCount) for row in result.trend] == [
        ("2026-09", 100, 12),
        ("2026-10", 500, 1),
    ]
    assert result.unmatchedOrders[0].salesOrder == "404"


async def test_audit_includes_unmatched_scs_and_matched_original_orders(monkeypatch):
    async def all_orders(**_filters):
        return [
            {
                "id": "order-1",
                "salesOrder": "1",
                "orderQuantity": 20,
                "aufnr": "P1",
                "plannedStartDate": "2026-09-15",
                "shipmentDate": "2026-09-15",
                "shipmentQuantity": 20,
            }
        ]

    async def all_rows(view_id, **_filters):
        if view_id == "SCS_DOA":
            return [doa("matched", "1", "是", 2), doa("missing", "404", "是", 3)]
        return [
            {
                "service_order": "matched",
                "change_type": "换上",
                "is_revoked": False,
                "raw": {"service_order": "matched", "change_type": "换上"},
            }
        ]

    async def export_rows(_resource, _keys, **_kwargs):
        return [{"_id": "order-1", "data": {"SAP_FIELD": "original"}}]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.data_gateway, "export_rows", export_rows)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    result = await doa_service.get_doa_audit(DoaFilters(dateFrom="2026-09-01"))
    assert [row["matchStatus"] for row in result["repairs"]] == ["已匹配", "未匹配"]
    assert result["orders"][0]["shipmentDate"] == "2026-09-15"
    assert result["orders"][0]["quantity"] == 20
    assert result["repairs"][0]["raw"] == {}
    assert result["changes"][0]["change_type"] == "换上"


async def test_drilldown_intersects_date_ranges_and_does_not_mark_filtered_orders_unmatched(
    monkeypatch,
):
    seen = {}

    async def all_orders(**_filters):
        return [
            {
                "salesOrder": "1",
                "orderQuantity": 20,
                "finalUser": "A",
                "plannedStartDate": "2026-09-15",
                "shipmentDate": "2026-09-15",
                "shipmentQuantity": 20,
            },
            {
                "salesOrder": "2",
                "orderQuantity": 30,
                "finalUser": "B",
                "plannedStartDate": "2026-09-15",
                "shipmentDate": "2026-09-15",
                "shipmentQuantity": 30,
            },
        ]

    async def all_rows(view_id, **filters):
        if view_id == "SCS_DOA":
            seen.update(filters)
            return [
                doa("one", "1", "是", 1),
                doa("two", "2", "是", 2),
                doa("missing", "3", "是", 3),
            ]
        return []

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    result = await doa_service._build_doa_dashboard(
        DoaFilters(
            dateFrom="2026-09-10",
            dateTo="2026-10-15",
            acceptedDateFrom="2026-09-01",
            acceptedDateTo="2026-09-30",
            customer="A",
        )
    )
    assert "acceptedDateFrom" not in seen
    assert "acceptedDateTo" not in seen
    assert result.summary.shippedCount == 20
    assert result.summary.matchedRepairRecords == 1
    assert result.summary.unmatchedRepairRecords == 0
    assert not result.unmatchedOrders


async def test_dashboard_uses_scs_scope_and_judgment_yes(monkeypatch):
    order_filters = {}

    async def all_orders(**_filters):
        order_filters.update(_filters)
        return [
            shipment("0001", 100, "2026-09-01"),
            shipment("0002", 80, "2026-09-01", company_5000=False),
        ]

    async def all_rows(view_id, **_filters):
        if view_id == "SCS_DOA":
            assert _filters["company5000"] == "true"
            assert _filters["judgment"] == "是"
            return [
                doa("yes", "0001", "是", 2),
                doa("no", "0001", "否", 3),
                doa("outside", "0002", "是", 5),
            ]
        return []

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    result = await doa_service.build_doa_dashboard(DoaFilters())

    assert result.summary.shippedCount == 180
    assert result.summary.repairCount == 7
    assert result.summary.repairRate == 3.89
    assert result.summary.matchedRepairRecords == 2
    assert order_filters == {}


async def test_dashboard_does_not_fall_back_to_order_quantity(monkeypatch):
    async def all_orders(**_filters):
        return [{"salesOrder": "0001", "orderQuantity": 100, "plannedStartDate": "2026-09-01"}]

    async def no_rows(*_args, **_kwargs):
        return []

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", no_rows)

    result = await doa_service._build_doa_dashboard(DoaFilters())
    assert result.summary.shippedCount == 0
    assert result.summary.repairRate is None


async def test_empty_shipment_results_keep_unmatched_scs_records_visible(monkeypatch):
    async def all_orders(**_filters):
        return []

    async def orders(**_kwargs):
        return {"items": [{"salesOrder": "XNC1", "orderQuantity": 100}], "total": 1}

    async def all_rows(view_id, **_filters):
        return [doa("scs", "XNC1", "是", 2)] if view_id == "SCS_DOA" else []

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.data_gateway, "orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    result = await doa_service._build_doa_dashboard(DoaFilters(dateFrom="2026-01-01"))
    assert result.summary.unmatchedRepairRecords == 1
    assert result.summary.repairRate is None
    assert result.summary.repairCount == 2


def test_conflicting_scs_customers_leave_shipments_unassigned():
    assert (
        doa_service._customer_names_by_order(
            [
                {"sales_order": "XNC1", "customer": "甲"},
                {"sales_order": "XNC1", "customer": "乙"},
            ]
        )
        == {}
    )


async def test_dashboard_exposes_same_snapshot_expiry_when_reused(monkeypatch):
    async def all_orders(**kwargs):
        return [shipment("1", 10, "2026-09-01")]

    async def all_rows(view_id, **kwargs):
        return [doa("one", "1", "是", 2)] if view_id == "SCS_DOA" else []

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")
    first = await doa_service.build_doa_dashboard(filters)
    second = await doa_service.build_doa_dashboard(filters)
    assert first.cacheExpiresAt is not None
    assert first.cacheExpiresAt == second.cacheExpiresAt


async def test_replacement_repairs_expose_defect_removed_parts_and_repair_person(monkeypatch):
    async def all_orders(**_filters):
        return [shipment("XNC1", 10, "2026-09-01")]

    async def all_rows(view_id, **_filters):
        if view_id == "SCS_DOA":
            return [
                {
                    **doa("one", "XNC1", "是", 1),
                    "service_order": "SH-1",
                    "host_sn": "HOST-1",
                    "detail_problem": "故障类型：Disk；Guest OS Disk Lost",
                    "engineer": "王泽群",
                },
                {
                    **doa("two", "XNC1", "是", 1),
                    "service_order": "SH-1",
                    "host_sn": "HOST-2",
                    "problem_conclusion": "GPU报错，更换GPU",
                    "engineer": "付东蔚",
                },
                {
                    **doa("three", "XNC1", "是", 1),
                    "service_order": "SH-3",
                    "host_sn": "HOST-UNMATCHED",
                    "detail_problem": "网卡链路降速",
                    "engineer": "王刚",
                },
            ]
        return [
            {
                "service_order": "SH-1",
                "change_type": "换上-up",
                "part_sn": "HOST-1",
                "part_number": "NEW-1",
                "part_name": "新硬盘",
                "operator": "操作员A",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-1",
                "part_number": "PN-DISK-1",
                "part_name": "3.84T SSD",
                "operator": "操作员A",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-1",
                "part_number": "PN-DISK-1",
                "part_name": "3.84T SSD",
                "operator": "操作员A",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-1",
                "part_number": "PN-CABLE-2",
                "part_name": "SAS线缆",
                "operator": "操作员B",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-1",
                "part_number": "PN-REVOKED",
                "part_name": "已撤销件",
                "operator": "撤销员",
                "is_revoked": True,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-2",
                "part_number": "PN-GPU-9",
                "part_name": "GPU 显卡",
                "operator": "操作员C",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-3",
                "change_type": "换上",
                "part_sn": "HOST-OTHER",
                "part_number": "NEW-NIC",
                "part_name": "新网卡",
                "operator": "操作员D",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-3",
                "change_type": "换下",
                "part_sn": "HOST-OTHER",
                "part_number": "PN-NIC-1",
                "part_name": "200G智能网卡",
                "operator": "",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
        ]

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)

    res = await doa_service.get_doa_repairs(
        DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30"),
        page=1,
        limit=50,
        replacement_only=True,
    )

    assert res.total == 3
    by_id = {item.id: item for item in res.items}
    assert by_id["one"].defectPhenomenon == "故障类型：Disk；Guest OS Disk Lost"
    assert by_id["one"].removedPartPn == "PN-DISK-1；PN-CABLE-2"
    assert by_id["one"].removedPartDesc == "3.84T SSD；SAS线缆"
    assert by_id["one"].repairPerson == "操作员A；操作员B"

    assert by_id["two"].defectPhenomenon == "GPU报错，更换GPU"
    assert by_id["two"].removedPartPn == "PN-GPU-9"
    assert by_id["two"].removedPartDesc == "GPU 显卡"
    assert by_id["two"].repairPerson == "操作员C"

    # When host_sn does not match change.part_sn, falls back to the service order's removed parts
    # and falls back to 换上 operator when 换下 operator is blank.
    assert by_id["three"].defectPhenomenon == "网卡链路降速"
    assert by_id["three"].removedPartPn == "PN-NIC-1"
    assert by_id["three"].removedPartDesc == "200G智能网卡"
    assert by_id["three"].repairPerson == "操作员D"
    assert by_id["three"].hasChange is True


async def test_repairs_support_keyword_has_change_and_duplicate_filters(monkeypatch):
    async def all_orders(**_filters):
        return [shipment("XNC1", 10, "2026-09-01")]

    async def all_rows(view_id, **_filters):
        if view_id == "SCS_DOA":
            return [
                {
                    **doa("rep1", "XNC1", "是", 1),
                    "doa_type": "整机DOA",
                    "doa_code": "KX202609100001",
                    "service_order": "SH-1",
                    "host_sn": "HOST-1",
                    "detail_problem": "硬盘离线告警",
                    "engineer": "王泽群",
                },
                {
                    **doa("rep2", "XNC1", "是", 1),
                    "doa_type": "整机DOA",
                    "doa_code": "KX202609100002",
                    "service_order": "SH-1",
                    "host_sn": "HOST-1",
                    "detail_problem": "重复报修硬盘离线",
                    "engineer": "王泽群",
                },
                {
                    **doa("norep", "XNC1", "是", 1),
                    "doa_code": "KX202609100003",
                    "service_order": "SH-2",
                    "host_sn": "HOST-2",
                    "detail_problem": "烤机重启恢复",
                    "engineer": "李明",
                },
            ]
        return [
            {
                "service_order": "SH-1",
                "change_type": "换上-up",
                "part_sn": "HOST-1",
                "part_number": "NEW-1",
                "part_name": "新盘",
                "operator": "王泽群",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
            {
                "service_order": "SH-1",
                "change_type": "换下",
                "part_sn": "HOST-1",
                "part_number": "PN-DISK-1",
                "part_name": "3.84T SSD",
                "operator": "王泽群",
                "is_revoked": False,
                "is_5000_company": True,
                "raw": {},
            },
        ]

    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    monkeypatch.setattr(doa_service.data_gateway, "all_orders", all_orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", all_rows)
    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")

    unreplaced = await doa_service.get_doa_repairs(filters, 1, 50, has_change=False)
    assert [(i.id, i.hasChange, i.repairPerson) for i in unreplaced.items] == [
        ("norep", False, "李明")
    ]

    by_keyword = await doa_service.get_doa_repairs(filters, 1, 50, keyword="PN-DISK-1")
    assert {i.id for i in by_keyword.items} == {"rep1", "rep2"}

    duplicates = await doa_service.get_doa_repairs(filters, 1, 50, duplicate_only=True)
    assert {i.id for i in duplicates.items} == {"rep1", "rep2"}
