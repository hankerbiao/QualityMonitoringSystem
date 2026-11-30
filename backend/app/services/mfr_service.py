"""Cached entry point for the MFR replacement-record dashboard."""

from app.schemas.mfr import MFRDashboardResponse, MFRFilters
from app.services.async_ttl_cache import AsyncTTLCache
from app.services.mfr_device_dashboard import build_mfr_dashboard_data

MFR_CACHE_TTL_SECONDS = 60.0
_MFR_DASHBOARD_CACHE = AsyncTTLCache()


async def build_mfr_dashboard(filters: MFRFilters) -> MFRDashboardResponse:
    return await _MFR_DASHBOARD_CACHE.get_or_set(
        filters.model_dump_json(),
        lambda: build_mfr_dashboard_data(filters),
        ttl_seconds=MFR_CACHE_TTL_SECONDS,
    )
