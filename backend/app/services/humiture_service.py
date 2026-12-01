"""Read fresh temperature and humidity data from the equipment system."""

import asyncio
import re
from datetime import datetime, timedelta
from typing import Any

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, ValidationError, field_validator

from app.base_access import base_allowed, current_base_permissions
from app.core.config import get_settings

COMPANIES = ("/coreCompany/list", {})
FACTORIES = ("/coreFactory/list", {})
LINES = ("/coreLine/list", {})
DEVICES = ("/coreDevice/list", {"category": 2})
STATUSES = ("/coreDict/getByCode", {"code": "grounding_status", "appLang": "zh-CN"})
COLORS = ("/coreDeviceColor/list", {})
REPORT_STATUSES = (1, 2, 3, 4, 5)
ABNORMAL_STATUS = 2
# The source requires both bounds, including for an unfiltered history query.
SOURCE_HISTORY_BOUNDS = {"timeStart": "1970-01-01 00:00:00", "timeEnd": "2099-12-31 23:59:59"}
EXPORT_PAGE_SIZE = 5_000

ORGANIZATION_FILTERS = {
    "coreDeviceId": DEVICES,
    "coreLineId": LINES,
    "coreFactoryId": FACTORIES,
    "coreCompanyId": COMPANIES,
}


class ReportRow(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    id: str
    coreLineName: str
    name: str
    uuid: str
    temperature: float | None = None
    temperatureLower: float | None = None
    temperatureUpper: float | None = None
    humidity: float | None = None
    humidityLower: float | None = None
    humidityUpper: float | None = None
    status: int | None = None
    statusTime: int | None = None
    createTime: str

    @field_validator(
        "temperature",
        "temperatureLower",
        "temperatureUpper",
        "humidity",
        "humidityLower",
        "humidityUpper",
        "status",
        "statusTime",
        mode="before",
    )
    @classmethod
    def empty_measurement(cls, value: object) -> object:
        return None if value == "" else value


class ReportPage(BaseModel):
    rows: list[ReportRow]
    total: int


class StatusCount(BaseModel):
    status: int | None
    count: int


class TimeBucket(BaseModel):
    start: str
    end: str
    count: int


class ReportStats(BaseModel):
    total: int
    statusCounts: list[StatusCount]
    abnormalTrend: list[TimeBucket]


class Option(BaseModel):
    id: int
    name: str


class ChildOption(Option):
    parentId: int


class DeviceOption(ChildOption):
    uuid: str


class StatusOption(Option):
    color: str = ""


class FilterOptions(BaseModel):
    companies: list[Option]
    factories: list[ChildOption]
    lines: list[ChildOption]
    devices: list[DeviceOption]
    statuses: list[StatusOption]
    baseRestricted: bool


def _client() -> httpx.AsyncClient:
    base_url = get_settings().HUMITURE_BASE_URL.rstrip("/")
    return httpx.AsyncClient(
        base_url=base_url,
        timeout=10.0,
        headers={"Accept": "application/json", "Referer": f"{base_url}/"},
        trust_env=False,
    )


async def _read(client: httpx.AsyncClient, path: str, params: dict) -> dict[str, Any]:
    try:
        response = await client.get(path, params=params)
        response.raise_for_status()
        payload = response.json()
        if (
            not isinstance(payload, dict)
            or payload.get("code") != 1
            or not isinstance(payload.get("data"), list)
            or any(not isinstance(row, dict) for row in payload["data"])
        ):
            raise ValueError("Invalid humiture response")
    except httpx.TimeoutException as exc:
        raise HTTPException(status_code=504, detail="温湿度数据源响应超时") from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="温湿度数据源查询失败") from exc
    return payload


async def _catalog(client: httpx.AsyncClient, endpoint: tuple[str, dict]) -> list[dict]:
    return (await _read(client, *endpoint))["data"]


async def get_filter_options() -> FilterOptions:
    async with _client() as client:
        companies, factories, lines, devices, statuses, colors = await asyncio.gather(
            *(
                _catalog(client, endpoint)
                for endpoint in (COMPANIES, FACTORIES, LINES, DEVICES, STATUSES, COLORS)
            ),
            return_exceptions=True,
        )

    for result in (companies, factories, lines, devices, statuses, colors):
        if isinstance(result, BaseException):
            raise result

    try:
        company_options = [
            Option.model_validate(row) for row in companies if base_allowed(row["name"])
        ]
        company_ids = {row.id for row in company_options}
        factory_options = [
            ChildOption(**row, parentId=row["coreCompanyId"])
            for row in factories
            if row["coreCompanyId"] in company_ids
        ]
        factory_ids = {row.id for row in factory_options}
        line_options = [
            ChildOption(**row, parentId=row["coreFactoryId"])
            for row in lines
            if row["coreFactoryId"] in factory_ids
        ]
        line_ids = {row.id for row in line_options}
        device_options = [
            DeviceOption(**row, parentId=row["coreLineId"])
            for row in devices
            if row["coreLineId"] in line_ids
        ]
        color_by_status = {
            row["dictKey"]: row["color"]
            for row in colors
            if re.fullmatch(r"#[\da-fA-F]{6}", row["color"])
        }
        return FilterOptions(
            companies=company_options,
            factories=factory_options,
            lines=line_options,
            devices=device_options,
            statuses=[
                StatusOption(
                    id=row["dictKey"],
                    name=row["name"],
                    color=color_by_status.get(row["dictKey"], ""),
                )
                for row in statuses
                if row["isUse"] == 1
            ],
            baseRestricted=current_base_permissions() is not None,
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise HTTPException(status_code=502, detail="温湿度筛选项格式异常") from exc


async def _allowed_company(
    client: httpx.AsyncClient,
    company_id: int | None,
    organization_key: str,
    organization_id: int | None,
) -> str:
    if company_id is None:
        raise HTTPException(status_code=403, detail="请先选择有权限的所属企业")
    companies = await _catalog(client, COMPANIES)
    name = next((row.get("name") for row in companies if row.get("id") == company_id), None)
    if not name or not base_allowed(name):
        raise HTTPException(status_code=403, detail="无权查看该企业的温湿度报表")
    if organization_key != "coreCompanyId":
        endpoint = ORGANIZATION_FILTERS[organization_key]
        items = await _catalog(client, endpoint)
        if not any(
            row.get("id") == organization_id and row.get("coreCompanyId") == company_id
            for row in items
        ):
            raise HTTPException(status_code=403, detail="所选厂区、产线或设备不属于该企业")
    return name


async def _prepare_report(client: httpx.AsyncClient, params: dict) -> tuple[dict, str | None]:
    company_id = params.get("coreCompanyId")
    # The source applies only the most specific organization filter.
    organization_key, organization_id = next(
        ((key, params[key]) for key in ORGANIZATION_FILTERS if key in params),
        ("coreCompanyId", None),
    )
    upstream_params = {k: v for k, v in params.items() if k not in ORGANIZATION_FILTERS}
    if organization_id is not None:
        upstream_params[organization_key] = organization_id

    company = None
    if current_base_permissions() is not None:
        company = await _allowed_company(client, company_id, organization_key, organization_id)
    return upstream_params, company


async def _read_report(client: httpx.AsyncClient, params: dict, company: str | None) -> dict:
    payload = await _read(client, "/humitureReport/list", params)
    try:
        total = int(payload["totalCount"] or 0)
        if total < len(payload["data"]):
            raise ValueError("Invalid row count")
    except (KeyError, TypeError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="温湿度报表格式异常") from exc
    if company is not None and any(
        str(row.get("coreLineName", "")).partition("/")[0] != company for row in payload["data"]
    ):
        raise HTTPException(status_code=502, detail="温湿度数据源未正确应用基地筛选")
    return {**payload, "totalCount": total}


async def get_report(params: dict) -> ReportPage:
    async with _client() as client:
        upstream_params, company = await _prepare_report(client, params)
        payload = await _read_report(client, upstream_params, company)
    return _report_page(payload)


def _report_page(payload: dict) -> ReportPage:
    try:
        return ReportPage(rows=payload["data"], total=payload["totalCount"])
    except ValidationError as exc:
        raise HTTPException(status_code=502, detail="温湿度报表格式异常") from exc


async def get_report_export(params: dict) -> ReportPage:
    async with _client() as client:
        upstream_params, company = await _prepare_report(client, params)
        upstream_params["pageSize"] = EXPORT_PAGE_SIZE

        async def read_page(current: int) -> ReportPage:
            payload = await _read_report(client, {**upstream_params, "current": current}, company)
            return _report_page(payload)

        first = await read_page(1)
        total = first.total
        rows: list[ReportRow] = []
        record_ids: set[str] = set()

        def append(page: ReportPage) -> None:
            if page.total != total:
                raise HTTPException(status_code=409, detail="导出期间记录数量发生变化，请重试")
            for row in page.rows:
                if row.id in record_ids:
                    raise HTTPException(status_code=409, detail="导出期间记录顺序发生变化，请重试")
                record_ids.add(row.id)
                rows.append(row)

        append(first)
        if total > EXPORT_PAGE_SIZE and first.rows:
            # Freeze the newest timestamp from the first page so fresh records
            # do not move subsequent pages while exporting all time.
            try:
                latest = datetime.fromisoformat(first.rows[0].createTime)
                end = datetime.fromisoformat(upstream_params["timeEnd"])
                upstream_params["timeEnd"] = min(latest, end).isoformat(sep=" ", timespec="seconds")
            except (TypeError, ValueError) as exc:
                raise HTTPException(status_code=502, detail="温湿度记录时间格式异常") from exc
            last_page = (total + EXPORT_PAGE_SIZE - 1) // EXPORT_PAGE_SIZE
            for start in range(2, last_page + 1, 2):
                pages = await asyncio.gather(
                    *(read_page(page) for page in range(start, min(start + 2, last_page + 1))),
                    return_exceptions=True,
                )
                for page in pages:
                    if isinstance(page, BaseException):
                        raise page
                    append(page)

        if len(rows) != total:
            raise HTTPException(status_code=502, detail="设备接口返回的导出记录不完整，请重试")
        return ReportPage(rows=rows, total=total)


def _trend_ranges(start: str, end: str) -> list[tuple[str, str]]:
    first, last = datetime.fromisoformat(start), datetime.fromisoformat(end)
    # The source includes both end points. Each second belongs to one bucket.
    seconds = int((last - first).total_seconds()) + 1
    # Very short windows are easier to read as a single bucket.
    size = min(6, max(1, seconds // 600))
    return [
        (
            (first + timedelta(seconds=i * seconds // size)).isoformat(sep=" "),
            (first + timedelta(seconds=(i + 1) * seconds // size - 1)).isoformat(sep=" "),
        )
        for i in range(size)
    ]


async def get_report_stats(params: dict, *, all_time: bool = False) -> ReportStats:
    async with _client() as client:
        upstream_params, company = await _prepare_report(client, params)
        base_params = {**upstream_params, "current": 1, "pageSize": 1}
        limit = asyncio.Semaphore(4)

        async def read(**overrides) -> dict:
            async with limit:
                return await _read_report(client, {**base_params, **overrides}, company)

        async def count(**overrides) -> int:
            return (await read(**overrides))["totalCount"]

        async def window() -> tuple[int, list[tuple[str, str]]]:
            latest = await read()
            total = latest["totalCount"]
            if not all_time:
                return total, _trend_ranges(params["timeStart"], params["timeEnd"])
            if not total:
                return total, []
            # The list is ordered newest first. Read its last record to find
            # the available history instead of dividing the broad bounds.
            oldest = await read(current=total) if total > 1 else latest
            if not latest["data"] or not oldest["data"]:
                return total, []
            try:
                start = oldest["data"][0]["createTime"]
                end = latest["data"][0]["createTime"]
                return total, _trend_ranges(start, end)
            except (KeyError, TypeError, ValueError) as exc:
                raise HTTPException(status_code=502, detail="温湿度记录时间格式异常") from exc

        totals = await asyncio.gather(
            window(),
            *(count(status=status) for status in REPORT_STATUSES),
            return_exceptions=True,
        )
        for value in totals:
            if isinstance(value, BaseException):
                raise value
        (total, ranges), *counts = totals
        status_counts = [
            StatusCount(status=status, count=value)
            for status, value in zip(REPORT_STATUSES, counts, strict=True)
        ]
        if other := max(0, total - sum(counts)):
            status_counts.append(StatusCount(status=None, count=other))

        abnormal = counts[REPORT_STATUSES.index(ABNORMAL_STATUS)]
        if not abnormal or len(ranges) <= 1:
            trend_counts = [abnormal] * len(ranges)
        else:
            trend_counts = await asyncio.gather(
                *(
                    count(status=ABNORMAL_STATUS, timeStart=start, timeEnd=end)
                    for start, end in ranges
                ),
                return_exceptions=True,
            )
            for value in trend_counts:
                if isinstance(value, BaseException):
                    raise value

    return ReportStats(
        total=total,
        statusCounts=status_counts,
        abnormalTrend=[
            TimeBucket(start=start, end=end, count=value)
            for (start, end), value in zip(ranges, trend_counts, strict=True)
        ],
    )
