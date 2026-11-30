#!/usr/bin/env python3
"""One-time cleanup for users created by the retired OA login flow.

This script is intentionally explicit and is never called during application startup.
It removes legacy users without a local password hash and revokes all sessions. The
business collections are untouched.
"""

from pymongo import MongoClient

from app.core.config import get_settings


def main() -> None:
    settings = get_settings()
    if not settings.MONGODB_URL.strip():
        raise SystemExit("MONGODB_URL must be set before cleanup")
    admin_username = settings.DEFAULT_ADMIN_USERNAME.strip()
    if not admin_username:
        raise SystemExit("DEFAULT_ADMIN_USERNAME must be set before cleanup")

    client = MongoClient(settings.MONGODB_URL, serverSelectionTimeoutMS=5000)
    try:
        client.admin.command("ping")
        db = client[settings.MONGODB_DB_NAME]
        legacy_filter = {
            "$and": [
                {"username": {"$ne": admin_username}},
                {
                    "$or": [
                        {"passwordHash": {"$exists": False}},
                        {"profile.auth_type": {"$ne": "local"}},
                    ]
                },
            ]
        }
        users_result = db.users.delete_many(legacy_filter)
        sessions_result = db.sessions.delete_many({})
        print(f"Removed {users_result.deleted_count} legacy OA users")
        print(f"Revoked {sessions_result.deleted_count} sessions")
        print("Business collections were not modified")
    finally:
        client.close()


if __name__ == "__main__":
    main()
