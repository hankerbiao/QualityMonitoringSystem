#!/usr/bin/env python3
"""
初始化默认配置数据到 MongoDB

读取后端环境变量与 .env，使用 pymongo 写入。

用法: python init_default_settings.py
"""

from datetime import datetime, timezone

from pymongo import MongoClient

from app.core.config import get_settings

CONNECT_TIMEOUT_MS = 5000  # 5 秒超时


def utcnow():
    return datetime.now(timezone.utc)


def main():
    settings = get_settings()
    if not settings.MONGODB_URL.strip():
        raise SystemExit("必须配置 MONGODB_URL")
    print(f"正在连接 MongoDB 数据库 {settings.MONGODB_DB_NAME}...")
    try:
        client = MongoClient(settings.MONGODB_URL, serverSelectionTimeoutMS=CONNECT_TIMEOUT_MS)
        client.admin.command("ping")
    except Exception as e:
        raise SystemExit(f"MongoDB 连接失败 ({type(e).__name__})，请检查 MONGODB_URL") from None

    db = client[settings.MONGODB_DB_NAME]
    configs = db["configs"]
    now = utcnow()

    # 1. 关键工位影像追溯（两个实时数据源共用凭据）
    process_record_config = {"key": "process_record_config", "username": "caokp"}
    configs.update_one(
        {"key": "process_record_config"},
        {"$setOnInsert": process_record_config},
        upsert=True,
    )
    print("✓ 关键工位影像追溯默认账号已初始化（密码请在系统设置中保存）")

    # 2. 邮件预警配置
    email_config = {
        "key": "email_alert_config",
        "enabled": True,
        "emails": "manager@company.com; quality-team@company.com",
        "triggerCondition": "当某机型周生产量达到设定阈值（默认 10 台），且实际 RTY 低于目标直通率时，系统将在每天 17:00 自动发送预警邮件。",
        "weeklyProductionThreshold": 10,
        "updatedAt": now,
    }
    configs.update_one(
        {"key": "email_alert_config"},
        {"$set": email_config, "$unset": {"lrrAlertThreshold": ""}},
        upsert=True,
    )
    print("✓ 邮件预警配置已写入（默认启用）")

    # 验证写入
    print("\n当前 configs 集合中的数据:")
    for doc in configs.find():
        key = doc.pop("key")
        doc.pop("_id", None)
        doc.pop("updatedAt", None)
        if "password" in doc:
            doc["password"] = "********"
        print(f"  [{key}] {doc}")

    client.close()
    print("\n初始化完成！")


if __name__ == "__main__":
    main()
