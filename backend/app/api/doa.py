"""DOA 报修率 API。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query

from app.api.auth import get_current_user
from app.auth_permissions import dashboard_dependency
from app.schemas.doa import (
    DoaDashboardResponse,
    DoaFilters,
    DoaRawFilters,
    DoaRepairsResponse,
)
from app.services.doa_service import (
    build_doa_dashboard,
    get_doa_audit,
    get_doa_options,
    get_doa_orders,
    get_doa_raw,
    get_doa_repairs,
)

router = APIRouter()


def _filters(
    dateFrom: str | None = None,
    dateTo: str | None = None,
    customer: str | None = None,
    customerId: str | None = None,
    model: str | None = None,
    timeGranularity: str = "month",
    acceptedDateFrom: str | None = None,
    acceptedDateTo: str | None = None,
    customers: list[str] | None = None,
    customerIds: list[str] | None = None,
    models: list[str] | None = None,
) -> DoaFilters:
    if timeGranularity not in {"year", "month", "day"}:
        timeGranularity = "month"
    return DoaFilters(
        dateFrom=dateFrom,
        dateTo=dateTo,
        acceptedDateFrom=acceptedDateFrom,
        acceptedDateTo=acceptedDateTo,
        customer=customer,
        customerId=customerId,
        model=model,
        customers=sorted(set(filter(None, customers or []))),
        customerIds=sorted(set(filter(None, customerIds or []))),
        models=sorted(set(filter(None, models or []))),
        timeGranularity=timeGranularity,
    )  # type: ignore[arg-type]


@router.get("/options", dependencies=[Depends(dashboard_dependency("doa"))])
async def doa_options(_: Annotated[dict, Depends(get_current_user)]):
    return await get_doa_options()


@router.get("/raw", dependencies=[Depends(dashboard_dependency("doa"))])
async def doa_raw(
    _: Annotated[dict, Depends(get_current_user)],
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=100),
    acceptedDateFrom: str | None = Query(None),
    acceptedDateTo: str | None = Query(None),
    keyword: str | None = Query(None, max_length=100),
    serviceNumber: str | None = Query(None, max_length=100),
    salesOrder: str | None = Query(None, max_length=100),
    serialNumber: str | None = Query(None, max_length=100),
    customer: str | None = Query(None, max_length=100),
    product: str | None = Query(None, max_length=100),
    doaType: str | None = Query(None, max_length=100),
    judgment: str | None = Query(None, max_length=20),
    processingStatus: str | None = Query(None, max_length=100),
):
    return await get_doa_raw(
        page,
        limit,
        DoaRawFilters(
            acceptedDateFrom=acceptedDateFrom,
            acceptedDateTo=acceptedDateTo,
            keyword=keyword,
            serviceNumber=serviceNumber,
            salesOrder=salesOrder,
            serialNumber=serialNumber,
            customer=customer,
            product=product,
            doaType=doaType,
            judgment=judgment,
            processingStatus=processingStatus,
        ),
    )


@router.get(
    "/orders",
    dependencies=[Depends(dashboard_dependency("doa"))],
)
async def doa_orders(
    _: Annotated[dict, Depends(get_current_user)],
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    customer: str | None = Query(None),
    customerId: str | None = Query(None),
    model: str | None = Query(None),
    timeGranularity: str = Query("month"),
    acceptedDateFrom: str | None = Query(None),
    acceptedDateTo: str | None = Query(None),
    customers: Annotated[list[str] | None, Query()] = None,
    customerIds: Annotated[list[str] | None, Query()] = None,
    models: Annotated[list[str] | None, Query()] = None,
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=1000),
):
    return await get_doa_orders(
        _filters(
            dateFrom,
            dateTo,
            customer,
            customerId,
            model,
            timeGranularity,
            acceptedDateFrom,
            acceptedDateTo,
            customers,
            customerIds,
            models,
        ),
        page,
        limit,
    )


@router.get(
    "/dashboard",
    response_model=DoaDashboardResponse,
    dependencies=[Depends(dashboard_dependency("doa"))],
)
async def doa_dashboard(
    _: Annotated[dict, Depends(get_current_user)],
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    customer: str | None = Query(None),
    customerId: str | None = Query(None),
    model: str | None = Query(None),
    timeGranularity: str = Query("month"),
    acceptedDateFrom: str | None = Query(None),
    acceptedDateTo: str | None = Query(None),
    customers: Annotated[list[str] | None, Query()] = None,
    customerIds: Annotated[list[str] | None, Query()] = None,
    models: Annotated[list[str] | None, Query()] = None,
):
    return await build_doa_dashboard(
        _filters(
            dateFrom,
            dateTo,
            customer,
            customerId,
            model,
            timeGranularity,
            acceptedDateFrom,
            acceptedDateTo,
            customers,
            customerIds,
            models,
        ),
    )


@router.get(
    "/audit",
    dependencies=[Depends(dashboard_dependency("doa-repairs"))],
)
async def doa_audit(
    _: Annotated[dict, Depends(get_current_user)],
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    customer: str | None = Query(None),
    customerId: str | None = Query(None),
    model: str | None = Query(None),
    timeGranularity: str = Query("month"),
    acceptedDateFrom: str | None = Query(None),
    acceptedDateTo: str | None = Query(None),
    customers: Annotated[list[str] | None, Query()] = None,
    customerIds: Annotated[list[str] | None, Query()] = None,
    models: Annotated[list[str] | None, Query()] = None,
):
    return await get_doa_audit(
        _filters(
            dateFrom,
            dateTo,
            customer,
            customerId,
            model,
            timeGranularity,
            acceptedDateFrom,
            acceptedDateTo,
            customers,
            customerIds,
            models,
        )
    )


@router.get(
    "/repairs",
    response_model=DoaRepairsResponse,
    dependencies=[Depends(dashboard_dependency("doa-repairs"))],
)
async def doa_repairs(
    _: Annotated[dict, Depends(get_current_user)],
    dateFrom: str | None = Query(None),
    dateTo: str | None = Query(None),
    customer: str | None = Query(None),
    customerId: str | None = Query(None),
    model: str | None = Query(None),
    timeGranularity: str = Query("month"),
    acceptedDateFrom: str | None = Query(None),
    acceptedDateTo: str | None = Query(None),
    customers: Annotated[list[str] | None, Query()] = None,
    customerIds: Annotated[list[str] | None, Query()] = None,
    models: Annotated[list[str] | None, Query()] = None,
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=50000),
    replacementOnly: bool = Query(False),
    unmatchedOnly: bool = Query(False),
    keyword: str | None = Query(None, max_length=100),
    hasChange: bool | None = Query(None),
    duplicateOnly: bool = Query(False),
):
    return await get_doa_repairs(
        _filters(
            dateFrom,
            dateTo,
            customer,
            customerId,
            model,
            timeGranularity,
            acceptedDateFrom,
            acceptedDateTo,
            customers,
            customerIds,
            models,
        ),
        page,
        limit,
        replacement_only=replacementOnly,
        unmatched_only=unmatchedOnly,
        keyword=keyword,
        has_change=hasChange,
        duplicate_only=duplicateOnly,
    )
