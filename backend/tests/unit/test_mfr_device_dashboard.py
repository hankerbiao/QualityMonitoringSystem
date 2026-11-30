from datetime import date
from unittest.mock import AsyncMock

import pytest

from app.schemas.mfr import MFRFilters
from app.services import mfr_device_dashboard as service
from app.services.async_ttl_cache import AsyncTTLCache


def change(
    *,
    change_id="C1",
    kind="换下",
    machine_sn="SN1",
    revoked=False,
    company=True,
    occurred="2026-11-01T12:00:00",
):
    return {
        "id": change_id,
        "service_order": "SO1",
        "customer": "客户",
        "change_type": kind,
        "part_number": "PN1",
        "part_sn": machine_sn,
        "part_name": "部件",
        "is_revoked": revoked,
        "create_at": occurred,
        "is_5000_company": company,
    }


@pytest.fixture(autouse=True)
def cached_sources(monkeypatch):
    monkeypatch.setattr(service, "_CHANGE_ROWS", AsyncTTLCache(max_entries=1, copy_values=False))
    monkeypatch.setattr(service, "_KK_COUNTS", AsyncTTLCache(max_entries=1, copy_values=False))
    shipments = AsyncMock(return_value=())
    monkeypatch.setattr(service.data_gateway, "kk_cumulative_deliveries", shipments)
    return shipments


async def test_counts_each_qualifying_swap_out_record_once(cached_sources, monkeypatch):
    cached_sources.return_value = (
        ("SO1", "2023-11", 100),
        ("SO1", "2026-11", 50),
    )
    scs_rows = AsyncMock(return_value=[
        change(change_id="C1", machine_sn="SN1"),
        change(change_id="C2", machine_sn="SN1", occurred="2026-11-01T14:00:00"),
        change(change_id="C3", machine_sn="SN2", occurred="2026-11-02T09:30:00"),
        change(change_id="C4", revoked=True),
        change(change_id="C5", company=False),
        change(change_id="C6", kind="换上"),
        change(change_id="C7", occurred="2026-10-31T23:59:59"),
    ])
    monkeypatch.setattr(service.scs_gateway, "all", scs_rows)

    result = await service.build_mfr_dashboard_data(
        MFRFilters(dateFrom="2026-11-01", dateTo="2026-11-30")
    )

    assert result.summary.faultCount == 3
    assert result.summary.fleetCount == 150
    assert result.summary.mfrRate == 2.0
    assert [(item.period, item.faultCount, item.fleetCount, item.mfrRate) for item in result.trend] == [
        ("2026-11", 3, 150, 2.0),
    ]
    assert [(item.period, item.faultCount) for item in result.dailyTrend if item.faultCount] == [
        ("2026-11-01", 2),
        ("2026-11-02", 1),
    ]
    assert [(item.changeId, item.deviceSn, item.faultDate) for item in result.faultDetails] == [
        ("C1", "SN1", "2026-11-01"),
        ("C2", "SN1", "2026-11-01"),
        ("C3", "SN2", "2026-11-02"),
    ]
    scs_rows.assert_awaited_once_with(
        "SCS_CHANGE",
        changeType="换下",
        company5000="true",
        **{"from": "2026-11-01", "to": "2026-11-30"},
    )
    cached_sources.assert_awaited_once_with(date_to=date(2026, 11, 30))


async def test_rejects_invalid_or_reversed_date_range(monkeypatch):
    source = AsyncMock()
    monkeypatch.setattr(service.scs_gateway, "all", source)
    with pytest.raises(ValueError, match="有效的 YYYY-MM-DD"):
        await service.build_mfr_dashboard_data(MFRFilters(dateFrom="2026-02-30", dateTo="2026-03-01"))
    with pytest.raises(ValueError, match="有效的 YYYY-MM-DD"):
        await service.build_mfr_dashboard_data(MFRFilters(dateFrom="2026-03-01", dateTo="2026-02-01"))
    source.assert_not_awaited()
