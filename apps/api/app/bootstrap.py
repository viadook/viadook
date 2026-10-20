"""Первый запуск на сервере: без пользователей в базе создаёт пространство и администратора из переменных окружения.

Нужные переменные: UX_BOOTSTRAP_ADMIN_EMAIL, UX_BOOTSTRAP_ADMIN_PASSWORD (не короче 10 символов); по желанию
UX_BOOTSTRAP_ADMIN_NAME и UX_BOOTSTRAP_WORKSPACE. Пароль считается временным: при первом входе его нужно сменить.
Если пользователи уже есть или переменные не заданы — ничего не делает (повторный запуск безопасен).
"""

import asyncio
import os
import sys

from sqlalchemy import func, select

from app.core.db import get_engine, get_sessionmaker
from app.core.security import hash_password
from app.models import Membership, User, Workspace
from app.models.enums import Role

MIN_PASSWORD = 10


async def bootstrap() -> str:
    email = os.environ.get("UX_BOOTSTRAP_ADMIN_EMAIL", "").strip().lower()
    password = os.environ.get("UX_BOOTSTRAP_ADMIN_PASSWORD", "")
    if not email or not password:
        return "пропуск: UX_BOOTSTRAP_ADMIN_EMAIL / UX_BOOTSTRAP_ADMIN_PASSWORD не заданы"
    if len(password) < MIN_PASSWORD:
        raise SystemExit(f"UX_BOOTSTRAP_ADMIN_PASSWORD короче {MIN_PASSWORD} символов")
    async with get_sessionmaker()() as db, db.begin():
        if await db.scalar(select(func.count()).select_from(User)):
            return "пропуск: пользователи уже есть"
        workspace = Workspace(name=os.environ.get("UX_BOOTSTRAP_WORKSPACE", "Рабочее пространство"))
        db.add(workspace)
        await db.flush()
        user = User(
            email=email,
            password_hash=hash_password(password),
            display_name=os.environ.get("UX_BOOTSTRAP_ADMIN_NAME", "Администратор"),
            must_change_password=True,
        )
        db.add(user)
        await db.flush()
        db.add(Membership(workspace_id=workspace.id, user_id=user.id, role=Role.ADMIN))
    return f"создан администратор {email} (пароль нужно сменить при первом входе)"


async def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    try:
        print(await bootstrap())
    finally:
        await get_engine().dispose()


if __name__ == "__main__":
    asyncio.run(main())
