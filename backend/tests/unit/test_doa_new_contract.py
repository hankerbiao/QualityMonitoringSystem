import pytest

from app.schemas.doa import DoaFilters
from app.services import doa_service
from tests.unit.doa_shipment_fixtures import mock_kk_batches  # noqa: F401


def order(sales, qty, date, model="M1", customer="A"):
    return {
        "id": sales + model,
        "salesOrder": sales,
        "orderQuantity": qty,
        "plannedStartDate": date,
        "shipmentDate": date,
        "shipmentQuantity": qty,
        "productionModel": model,
        "finalUser": customer,
    }


def repair(id, sales, product, qty, date="2026-09-10"):
    return {
        "id": id,
        "sales_order": sales,
        "judgment": "是",
        "repair_count": qty,
        "accepted_at": date,
        "doa_code": "KX" + date.replace("-", "") + "0001",
        "service_order": id,
        "host_sn": id,
        "part_sn": "",
        "product": product,
        "customer": "",
        "raw": {},
    }


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ('["000123", "456"]', ["123", "456"]),
        ("[123 456]", ["123", "456"]),
        (["000123", "456"], ["123", "456"]),
        ("[]", []),
        ("[123 broken]", None),
        ('["123", ""]', None),
    ],
)
def test_production_order_keys_reject_incomplete_or_invalid_values(raw, expected):
    assert doa_service._production_order_keys(raw) == expected


async def test_customer_uses_all_production_orders_and_plan_date(monkeypatch):
    async def orders(**kwargs):
        return [
            {**order("1001", 10, "2026-09-01", customer="字跳"), "aufnr": "000000123456"},
            {**order("1002", 20, "2026-09-01", customer="字跳"), "aufnr": "123457"},
            {**order("1003", 30, "2026-09-01", customer="其他"), "aufnr": "123458"},
        ]

    async def rows(view, **kwargs):
        if view != "SCS_DOA":
            return []
        return [
            {
                **repair("ok", "XNC1", "M1", 2, "2026-10-20"),
                "doa_code": "KX202609010001",
                "raw": {"production_orders": "[123456 123457]"},
            },
            {**repair("missing", "XNC2", "M1", 4), "raw": {"production_orders": "[123456 999999]"}},
            {
                **repair("conflict", "XNC3", "M1", 8),
                "raw": {"production_orders": "[123456 123458]"},
            },
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)

    async def export_rows(_resource, ids, **kwargs):
        return [{"_id": value} for value in ids]

    monkeypatch.setattr(doa_service.data_gateway, "export_rows", export_rows)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    selected = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30", customers=["字跳"])
    dashboard = await doa_service.build_doa_dashboard(selected)
    details = await doa_service.get_doa_repairs(selected, 1, 50)
    assert dashboard.summary.shippedCount == 30
    assert dashboard.summary.repairCount == 2
    assert [(r.id, r.customer) for r in details.items] == [("ok", "字跳")]
    all_rows = await doa_service.get_doa_repairs(
        DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30"), 1, 50
    )
    assert {r.id: r.customer for r in all_rows.items} == {
        "ok": "字跳",
        "missing": "未匹配客户",
        "conflict": "未填写",
    }
    audit = await doa_service.get_doa_audit(DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30"))
    assert {row["id"]: row["matchStatus"] for row in audit["repairs"]} == {
        "ok": "已匹配",
        "missing": "未匹配",
        "conflict": "已匹配",
    }
    october = await doa_service.build_doa_dashboard(
        DoaFilters(dateFrom="2026-10-01", dateTo="2026-10-30", customers=["字跳"])
    )
    assert october.summary.repairCount == 0


async def test_all_orders_and_unmatched_repairs_count_in_summary_and_trend(monkeypatch):
    async def orders(**kwargs):
        return [
            order("1", 100, "2026-09-01"),
            order("2", 100, "2026-09-02"),
            order("3", 500, "2026-10-01"),
        ]

    async def rows(view, **kwargs):
        return (
            [repair("a", "1", "M1_config", 1), repair("b", "404", "M1_config", 2)]
            if view == "SCS_DOA"
            else []
        )

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")
    result = await doa_service.build_doa_dashboard(filters)
    assert result.summary.shippedCount == 200
    assert result.summary.repairCount == 3
    assert result.summary.repairRate == 1.5
    assert [(x.period, x.shippedCount, x.repairCount) for x in result.trend] == [
        ("2026-09", 200, 3)
    ]
    assert (await doa_service.get_doa_repairs(filters, 1, 50)).total == 2


async def test_multi_model_product_is_attributed_and_unknown_separately(monkeypatch):
    async def orders(**kwargs):
        return [order("1", 100, "2026-09-01", "M1"), order("1", 50, "2026-09-01", "M10")]

    async def rows(view, **kwargs):
        return (
            [repair("a", "1", "M10_config", 3), repair("b", "1", "unknown", 2)]
            if view == "SCS_DOA"
            else []
        )

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    all_data = await doa_service.build_doa_dashboard(DoaFilters())
    models = {x.key: x for x in all_data.byModel}
    assert models["M10"].repairCount == 3
    assert models["未匹配机型"].repairCount == 2
    selected = await doa_service.build_doa_dashboard(DoaFilters(models=["M10"]))
    assert selected.summary.shippedCount == 50
    assert selected.summary.repairCount == 3
    details = await doa_service.get_doa_repairs(DoaFilters(models=["未匹配机型"]), 1, 50)
    assert [x.id for x in details.items] == ["b"]


async def test_order_details_match_denominator_filters_and_paginate(monkeypatch):
    async def orders(**kwargs):
        return [
            order("1", 10, "2026-09-01", "M1"),
            order("2", 20, "2026-09-02", "M1"),
            order("3", 30, "2026-10-01", "M1"),
        ]

    async def rows(view, **kwargs):
        return []

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")
    page = await doa_service.get_doa_orders(filters, 2, 1)
    assert page["total"] == 2
    assert page["totalQuantity"] == 30
    assert page["items"][0]["salesOrder"] == "2"


async def test_blank_quantity_is_excluded_but_zero_is_counted(monkeypatch):
    async def orders(**kwargs):
        return [order("1", 10, "2026-09-01")]

    async def rows(view, **kwargs):
        return (
            [
                {**repair("pending", "1", "M1", 4), "status": "待受理"},
                repair("missing", "1", "M1", ""),
                {**repair("blank", "1", "M1", "  "), "gstrs_status": ""},
                repair("zero", "1", "M1", 0),
                {**repair("unmatched_blank", "1", "M1", None), "gstrs_status": "unmatched"},
            ]
            if view == "SCS_DOA"
            else []
        )

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    dashboard = await doa_service.build_doa_dashboard(DoaFilters())
    details = await doa_service.get_doa_repairs(DoaFilters(), 1, 50)
    assert dashboard.summary.repairCount == 0
    assert dashboard.summary.matchedRepairRecords == 1
    assert dashboard.summary.invalidDeclarationDateRecords == 0
    assert [r.id for r in details.items] == ["zero"]


async def test_repair_uses_declaration_date_and_invalid_codes_are_listed_separately(monkeypatch):
    async def orders(**kwargs):
        return [order("1", 100, "2026-09-01")]

    async def rows(view, **kwargs):
        if view != "SCS_DOA":
            return []
        return [
            {
                **repair("in", "1", "M1", 2, "2026-10-10"),
                "doa_code": "KX202609010001",
                "gstrs_status": "matched",
            },
            {
                **repair("out", "1", "M1", 3, "2026-09-10"),
                "doa_code": "KX202610010001",
                "gstrs_status": "matched",
            },
            {
                **repair("unknown", "1", "M1", 7, "2026-09-10"),
                "doa_code": "KX202609310001",
                "gstrs_status": "unmatched",
            },
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    filters = DoaFilters(dateFrom="2026-09-01", dateTo="2026-09-30")
    result = await doa_service.build_doa_dashboard(filters)
    assert result.summary.repairCount == 2
    assert result.summary.invalidDeclarationDateRecords == 1
    assert [(item.period, item.repairCount) for item in result.trend] == [("2026-09", 2)]
    normal = await doa_service.get_doa_repairs(filters, 1, 50)
    missing = await doa_service.get_doa_repairs(filters, 1, 50, unmatched_only=True)
    assert [item.id for item in normal.items] == ["in"]
    assert [item.id for item in missing.items] == ["unknown"]


async def test_dashboard_counts_valid_declaration_codes_without_plan_backfill(monkeypatch):
    async def orders(**kwargs):
        return [order("XNC1", 999, "2026-09-01")]

    async def shipments(*, date_from, date_to):
        assert (date_from, date_to) == ("2026-11-01", "2026-11-25")
        return [
            {
                "salesOrder": "XNC1",
                "shipmentDate": "2026-11-24",
                "quantity": 100,
                "deliveryNumber": "D1",
                "deliveryItem": "10",
                "model": "M1",
            }
        ]

    async def rows(view, **kwargs):
        if view != "SCS_DOA":
            return []
        return [
            {**repair("valid", "XNC1", "M1", 3), "doa_code": "KX202611240016", "gstrs_status": ""},
            {
                **repair("pending", "XNC1", "M1", 4),
                "doa_code": "KX202611240017",
                "status": "待受理",
            },
            {**repair("invalid", "XNC1", "M1", 8), "doa_code": "KX202611310018"},
            {**repair("out", "XNC1", "M1", 5), "doa_code": "KX202611260019"},
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.data_gateway, "kk_shipment_batches", shipments, raising=False)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    filters = DoaFilters(dateFrom="2026-11-01", dateTo="2026-11-25", timeGranularity="day")
    dashboard = await doa_service.build_doa_dashboard(filters)
    assert dashboard.summary.shippedCount == 100
    assert dashboard.summary.repairCount == 3
    assert dashboard.summary.repairRate == 3
    assert dashboard.summary.invalidDeclarationDateRecords == 1
    assert [(row.period, row.shippedCount, row.repairCount) for row in dashboard.trend] == [
        ("2026-11-24", 100, 3)
    ]
    normal = await doa_service.get_doa_repairs(filters, 1, 50)
    assert [(row.id, row.declarationDate) for row in normal.items] == [("valid", "2026-11-24")]
    assert (await doa_service.get_doa_orders(filters, 1, 50))["totalQuantity"] == 100


@pytest.mark.parametrize("delivery_name", ["", "KK最终用户"])
async def test_cross_month_repairs_and_shipments_use_same_customer(monkeypatch, delivery_name):
    async def orders(**kwargs):
        return [order("XNC3", 70, "2026-12-01", customer="SAP客户"), order("XNC2", 50, "2026-12-01", customer="不应覆盖")]

    async def shipments(*, date_from, date_to):
        assert (date_from, date_to) == ("2026-12-01", "2026-12-31")
        return [
            {
                "salesOrder": "XNC2",
                "customerId": "00042",
                "NAME_ZU": delivery_name,
                "shipmentDate": "2026-12-01",
                "quantity": 50,
            },
            {
                "salesOrder": "XNC3",
                "customerId": "99",
                "shipmentDate": "2026-12-01",
                "quantity": 70,
            },
            {"salesOrder": "XNC4", "customerId": "00077", "shipmentDate": "2026-12-01", "quantity": 3},
        ]

    async def delivery_rows(_method, _path, *, filters, **kwargs):
        return (
            [{"VBELN": "XNC1", "KUNNR": "42", "WADAT": "20261130", "NAME_ZU": delivery_name}]
            if filters["salesOrder"] == "XNC1"
            else []
        )

    async def rows(view, **kwargs):
        if view == "SCS_CHANGE":
            return [{"service_order": "cross-month", "change_type": "换上", "raw": {}}]
        return [
            {**repair("cross-month", "XNC1", "M1", 2, "2026-12-02"), "customer": "SCS客户"},
            {**repair("historical", "XNC2", "M1", 1, "2026-11-30"), "customer": "SCS客户"},
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.data_gateway, "kk_shipment_batches", shipments)
    monkeypatch.setattr(doa_service.data_gateway, "all_pages", delivery_rows)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)

    customer = delivery_name or "SCS客户"
    filters = DoaFilters(dateFrom="2026-12-01", dateTo="2026-12-31", customers=[customer])
    assert (await doa_service.get_doa_options())["customers"] == ["SCS客户"]
    dashboard = await doa_service.build_doa_dashboard(filters)
    assert dashboard.customerOptions == sorted(["00077", "SAP客户", customer])
    assert dashboard.customerOptionLabels == {}
    assert dashboard.summary.shippedCount == 50
    assert dashboard.summary.repairCount == dashboard.summary.replacementCount == 2
    assert dashboard.summary.repairRate == 4
    assert [(r.period, r.shippedCount, r.repairCount) for r in dashboard.trend] == [
        ("2026-12", 50, 2)
    ]
    assert (await doa_service.get_doa_orders(filters, 1, 50))["totalQuantity"] == 50
    detail = await doa_service.get_doa_repairs(filters, 1, 50)
    assert [(r.id, r.customer, r.customerId) for r in detail.items] == [("cross-month", customer, "42")]
    other = filters.model_copy(update={"customers": ["SAP客户"]})
    unmatched = await doa_service.build_doa_dashboard(other)
    assert unmatched.summary.repairCount == 0
    assert unmatched.summary.shippedCount == 70
    raw_id = filters.model_copy(update={"customers": ["00077"]})
    assert (await doa_service.get_doa_orders(raw_id, 1, 50))["totalQuantity"] == 3


async def test_duplicate_host_declarations_keep_details_and_count_on_first_valid_day(monkeypatch):
    def host_row(record_id, day, host_sn, qty=1, **overrides):
        return {
            **repair(record_id, "XNC1", "M1", qty, day),
            "service_order": "S1",
            "host_sn": host_sn,
            "host_model": "M1",
            "part_sn": record_id,
            "doa_type": "整机DOA",
            **overrides,
        }

    async def orders(**kwargs):
        return [order("XNC1", 100, "2026-10-09")]

    async def rows(view, **kwargs):
        if view == "SCS_CHANGE":
            return [{"service_order": "S1", "change_type": "换上", "raw": {}}]
        return [
            host_row("repeat", "2026-10-20", "H1"),
            host_row("first", "2026-10-09", "H1"),
            host_row("other-host", "2026-10-20", "H2"),
            host_row("other-service", "2026-10-20", "H1", 4, service_order="S2"),
            host_row("invalid", "2026-10-01", "H1", doa_code="KX202610000001"),
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_orders", orders)
    monkeypatch.setattr(doa_service.scs_gateway, "all", rows)
    monkeypatch.setattr(doa_service, "_DOA_SNAPSHOT_CACHE", doa_service.AsyncTTLCache())
    filters = DoaFilters(dateFrom="2026-10-01", dateTo="2026-10-31", timeGranularity="day")
    dashboard = await doa_service.build_doa_dashboard(filters)
    assert dashboard.summary.repairCount == 6
    assert dashboard.summary.repairRate == 6
    assert dashboard.summary.matchedRepairRecords == 4
    assert dashboard.summary.replacementCount == 2
    assert dashboard.byModel[0].repairCount == dashboard.byCustomer[0].repairCount == 6
    assert [(item.period, item.repairCount) for item in dashboard.trend] == [
        ("2026-10-09", 1),
        ("2026-10-20", 5),
    ]
    detail = await doa_service.get_doa_repairs(filters, 1, 50)
    assert detail.totalRepairCount == 7
    assert {item.id: item.remark for item in detail.items} == {
        "repeat": "有多起报修",
        "first": "有多起报修",
        "other-host": "",
        "other-service": "",
    }
    assert [(item.id, item.countedRepairCount) for item in detail.items] == [
        ("repeat", 0),
        ("first", 1),
        ("other-host", 1),
        ("other-service", 4),
    ]
    audit = await doa_service.get_doa_audit(filters)
    assert sum(row["countedRepairCount"] for row in audit["repairs"]) == 6
    late = filters.model_copy(update={"dateFrom": "2026-10-20"})
    late_details = await doa_service.get_doa_repairs(late, 1, 50, replacement_only=True)
    assert late_details.items[0].remark == "有多起报修"
    assert [(item.id, item.countedRepairCount) for item in late_details.items] == [
        ("repeat", 0),
        ("other-host", 1),
    ]
    assert (await doa_service.build_doa_dashboard(late)).summary.repairCount == 5
