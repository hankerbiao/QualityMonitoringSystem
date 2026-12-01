"""温湿度设备报表实时查询 API。"""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from fastapi import Response as FastAPIResponse
from pydantic import BaseModel, Field

from app.auth_permissions import dashboard_dependency
from app.schemas.common import Response
from app.services.humiture_service import (
    SOURCE_HISTORY_BOUNDS,
    FilterOptions,
    ReportPage,
    ReportStats,
    get_filter_options,
    get_report,
    get_report_export,
    get_report_stats,
)

router = APIRouter(dependencies=[Depends(dashboard_dependency("humiture-report"))])


class ReportCriteria(BaseModel):
    timeStart: datetime | None = None
    timeEnd: datetime | None = None
    allTime: bool = False
    coreCompanyId: int | None = Field(None, gt=0)
    coreFactoryId: int | None = Field(None, gt=0)
    coreLineId: int | None = Field(None, gt=0)
    coreDeviceId: int | None = Field(None, gt=0)
    uuid: str = Field("", max_length=100)

    def source_params(self) -> dict:
        params = self.model_dump(
            exclude_none=True, exclude={"uuid", "allTime", "timeStart", "timeEnd"}
        )
        if self.allTime:
            if self.timeStart is not None or self.timeEnd is not None:
                raise HTTPException(status_code=400, detail="全部时间与自定义时间不能同时使用")
            params.update(SOURCE_HISTORY_BOUNDS)
        else:
            if self.timeStart is None or self.timeEnd is None:
                raise HTTPException(status_code=400, detail="请选择完整时间范围或全部时间")
            if self.timeStart.tzinfo is not None or self.timeEnd.tzinfo is not None:
                raise HTTPException(status_code=400, detail="请使用北京时间查询")
            if self.timeStart > self.timeEnd:
                raise HTTPException(status_code=400, detail="开始时间不能晚于结束时间")
            params["timeStart"] = self.timeStart.isoformat(sep=" ", timespec="seconds")
            params["timeEnd"] = self.timeEnd.isoformat(sep=" ", timespec="seconds")
        if serial := self.uuid.strip():
            params["uuid"] = serial
        return params


class ReportFilterQuery(ReportCriteria):
    status: int | None = Field(None, gt=0)


class ReportQuery(ReportFilterQuery):
    current: int = Field(1, ge=1)
    pageSize: int = Field(10, ge=1, le=100)


@router.get("/filter-options", response_model=Response[FilterOptions])
async def list_options(response: FastAPIResponse):
    response.headers["Cache-Control"] = "private, no-store"
    return Response(success=True, data=await get_filter_options())


@router.get("/list", response_model=Response[ReportPage])
async def list_report(query: Annotated[ReportQuery, Depends()], response: FastAPIResponse):
    response.headers["Cache-Control"] = "private, no-store"
    return Response(success=True, data=await get_report(query.source_params()))


@router.get("/export-data", response_model=Response[ReportPage])
async def export_report_data(
    query: Annotated[ReportFilterQuery, Depends()], response: FastAPIResponse
):
    response.headers["Cache-Control"] = "private, no-store"
    return Response(success=True, data=await get_report_export(query.source_params()))


@router.get("/stats", response_model=Response[ReportStats])
async def report_stats(query: Annotated[ReportCriteria, Depends()], response: FastAPIResponse):
    response.headers["Cache-Control"] = "private, no-store"
    return Response(
        success=True, data=await get_report_stats(query.source_params(), all_time=query.allTime)
    )
