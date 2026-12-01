"""Adapt test shipment records to the KK batch transport."""

import pytest

from app.services import doa_service


@pytest.fixture(autouse=True)
def mock_kk_batches(monkeypatch):
    async def shipments(*, date_from, date_to):
        orders = await doa_service.data_gateway.all_orders()
        return [
            {
                "salesOrder": row["salesOrder"],
                "customerId": row.get("customerId", ""),
                "shipmentDate": row["shipmentDate"],
                "quantity": row["shipmentQuantity"],
                "deliveryNumber": f"delivery-{index}",
                "deliveryItem": "10",
                "model": row.get("productionModel", ""),
            }
            for index, row in enumerate(orders)
            if row.get("shipmentDate")
            and date_from <= row["shipmentDate"] <= date_to
            and row.get("shipmentQuantity", 0) > 0
        ]

    monkeypatch.setattr(doa_service.data_gateway, "kk_shipment_batches", shipments)

    async def delivery_rows(_method, _path, *, filters, **kwargs):
        return [
            {"VBELN": row["salesOrder"], "KUNNR": row.get("customerId", ""), "WADAT": row["shipmentDate"]}
            for row in await doa_service.data_gateway.all_orders()
            if row["salesOrder"] == filters["salesOrder"]
            and row.get("shipmentDate")
            and row.get("shipmentQuantity", 0) > 0
        ]

    monkeypatch.setattr(doa_service.data_gateway, "all_pages", delivery_rows)
