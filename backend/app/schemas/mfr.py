"""MFR (整机现网月化故障率) API models."""

from pydantic import BaseModel, Field


class MFRFilters(BaseModel):
    dateFrom: str
    dateTo: str


class MFRTrendItem(BaseModel):
    key: str
    period: str
    faultCount: int = 0
    fleetCount: float | None = None
    mfrRate: float | None = None


class MFRDailyTrendItem(BaseModel):
    period: str
    faultCount: int = 0


class MFRSummary(BaseModel):
    faultCount: int = 0
    fleetCount: float | None = None
    mfrRate: float | None = None
    denominatorSource: str = "unavailable"
    shipmentDeviceCount: int = 0


class MFRFaultDetail(BaseModel):
    deviceSn: str
    faultDate: str
    serviceOrder: str
    changeId: str
    changeType: str
    occurredAt: str
    partNumber: str
    partName: str
    customer: str


class MFRDashboardResponse(BaseModel):
    filters: MFRFilters
    summary: MFRSummary
    trend: list[MFRTrendItem] = Field(default_factory=list)
    dailyTrend: list[MFRDailyTrendItem] = Field(default_factory=list)
    faultDetails: list[MFRFaultDetail] = Field(default_factory=list)
