"""
Configuration management using pydantic-settings
"""

from functools import lru_cache
from typing import Final

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_SECRETS: Final = {
    "change-me",
    "change-me-before-production",
    "change-me-alert-report-token-secret-please-override",
    "default-jwt-secret-change-in-production",
    "your-secret-here",
    "replace-me",
}


class Settings(BaseSettings):
    """应用配置"""

    # 应用基础配置
    APP_NAME: str = "QualiBoard"
    DEBUG: bool = True

    # MongoDB 配置
    MONGODB_URL: str = ""
    MONGODB_DB_NAME: str = "quali-board"
    # Read-only data gateway for SAP/HANA-backed dashboard data. It is the
    # authoritative source for all migrated quality dashboard data.
    DATA_GATEWAY_URL: str = ""
    DOA_LOCAL_KK_MONGODB_URL: str = ""
    DATA_GATEWAY_TIMEOUT_SECONDS: float = 120.0
    DATA_GATEWAY_QUERY_CONCURRENCY: int = 32
    # Short-lived source cache shared by dashboard requests.  This caches
    # gateway responses only; all dashboard calculations remain in this app.
    DATA_GATEWAY_CACHE_TTL_SECONDS: float = 10.0
    PROCESS_RECORD_CREDENTIAL_KEY: str = ""
    HUMITURE_BASE_URL: str = "http://10.2.20.12:8087"

    # API 配置
    API_V1_PREFIX: str = "/api"

    # 本地管理员登录；生产环境必须显式配置
    DEFAULT_ADMIN_USERNAME: str = ""
    DEFAULT_ADMIN_PASSWORD: str = ""

    SESSION_EXPIRE_DAYS: int = 30
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30
    AUTH_COOKIE_SECURE: bool = False
    JWT_SECRET: str = ""

    # CORS 白名单（生产环境必须显式配置，禁止用 "*"）
    CORS_ORIGINS: list[str] = Field(default_factory=lambda: ["http://localhost:4000"])

    # 告警报表公开链接（免登录签名 token）
    ALERT_TOKEN_SECRET: str = ""
    ALERT_TOKEN_TTL_DAYS: int = 7
    # 报表链接指向的前端地址（用于邮件中拼装 URL）
    APP_PUBLIC_BASE_URL: str = "https://apps.1oa.com.cn/QualiBoard"

    # 邮件服务配置；Token 仅通过环境变量注入，不写入代码仓库。
    MAIL_PROXY_URL: str = (
        "https://one.1oa.com.cn/springboard/api/v1/integrations/mail/app"
    )
    MAIL_PROXY_TOKEN: str = ""

    MATERIAL_VENDOR_API_URL: str = "http://10.17.150.235:18080/api/hana/material-vendor"

    # OA employee search credentials are used server-side only.
    OA_EMPLOYEE_SEARCH_URL: str = (
        "https://meilisearch.1oa.com.cn/documents/api/v1/collections/oa_employees/search"
    )
    OA_EMPLOYEE_SEARCH_API_KEY: str = ""

    # 日志配置
    LOG_DIR: str = "logs"
    LOG_LEVEL: str = "INFO"
    LOG_ROTATION: str = "500 MB"
    LOG_RETENTION: str = "30 days"
    LOG_COMPRESSION: str = "zip"
    LOG_JSON_FORMAT: bool = False

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore",
    )


def validate_security_settings(settings: Settings) -> None:
    """Validate mandatory runtime configuration before infrastructure starts."""
    if not settings.DATA_GATEWAY_URL.strip():
        raise RuntimeError("必须配置 DATA_GATEWAY_URL")
    if settings.DEBUG:
        return

    required_secrets = {
        "JWT_SECRET": settings.JWT_SECRET,
        "ALERT_TOKEN_SECRET": settings.ALERT_TOKEN_SECRET,
        "DEFAULT_ADMIN_USERNAME": settings.DEFAULT_ADMIN_USERNAME,
        "DEFAULT_ADMIN_PASSWORD": settings.DEFAULT_ADMIN_PASSWORD,
    }
    invalid = [name for name, value in required_secrets.items() if _is_weak_secret(value, name)]
    if invalid:
        names = ", ".join(invalid)
        raise RuntimeError(f"生产环境必须配置强安全凭据: {names}")


def _is_weak_secret(value: str, name: str) -> bool:
    normalized = value.strip().lower()
    if not normalized or normalized in PLACEHOLDER_SECRETS:
        return True
    if name == "DEFAULT_ADMIN_PASSWORD":
        return normalized in {"admin", "admin123", "password", "changeme"} or len(value) < 12
    if name == "DEFAULT_ADMIN_USERNAME":
        return not normalized
    return len(value) < 32


@lru_cache
def get_settings() -> Settings:
    """获取配置单例"""
    return Settings()
