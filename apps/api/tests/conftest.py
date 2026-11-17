"""Тестовая среда: отдельная БД ux_test, миграции Alembic, чистка таблиц после каждого теста."""

import os
import subprocess
import sys
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path

import asyncpg
import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

TEST_DB_URL = os.environ.get("UX_TEST_DATABASE_URL", "postgresql+asyncpg://ux:ux_dev_password@localhost:55442/ux_test")
# Настройки читаются при первом обращении: подменяем до импорта приложения
os.environ["UX_DATABASE_URL"] = TEST_DB_URL
os.environ["UX_MEDIA_BACKEND"] = "fake"
os.environ["UX_STORAGE_BACKEND"] = "local"  # обычные тесты не трогают хранилище среды разработки
for _var in (
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
):  # локальные прокси ломают клиентов LiveKit
    os.environ.pop(_var, None)

from app.core.clock import set_clock  # noqa: E402
from app.core.db import get_engine, get_sessionmaker  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.main import create_app  # noqa: E402
from app.models import Membership, User, Workspace  # noqa: E402
from app.models.enums import Role  # noqa: E402

pytest_plugins = ["tests.storage_fixtures"]

PASSWORD = "correct-horse-battery"
API_DIR = Path(__file__).resolve().parents[1]


def _admin_dsn() -> tuple[str, str]:
    dsn = TEST_DB_URL.replace("postgresql+asyncpg://", "postgresql://")
    base, name = dsn.rsplit("/", 1)
    return base + "/postgres", name


@pytest_asyncio.fixture(scope="session", autouse=True)
async def _database() -> AsyncIterator[None]:
    admin_dsn, name = _admin_dsn()
    conn = await asyncpg.connect(admin_dsn)
    await conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    await conn.execute(f'CREATE DATABASE "{name}"')
    await conn.close()
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=API_DIR, check=True)
    yield
    await get_engine().dispose()


@pytest_asyncio.fixture(autouse=True)
async def _clean() -> AsyncIterator[None]:
    yield
    set_clock(None)
    async with get_engine().begin() as conn:
        tables = (
            (
                await conn.execute(
                    text("select tablename from pg_tables where schemaname='public' and tablename <> 'alembic_version'")
                )
            )
            .scalars()
            .all()
        )
        if tables:
            await conn.execute(text("TRUNCATE " + ", ".join(f'"{t}"' for t in tables) + " CASCADE"))


@pytest_asyncio.fixture
async def db() -> AsyncIterator[AsyncSession]:
    async with get_sessionmaker()() as session, session.begin():
        yield session


@dataclass
class Account:
    workspace_id: uuid.UUID
    user_id: uuid.UUID
    email: str
    role: Role


@pytest.fixture
def anon() -> Callable[[], httpx.AsyncClient]:
    app = create_app()
    return lambda: httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test/api/v1")


@pytest_asyncio.fixture
async def make_account() -> Callable[..., Awaitable[Account]]:
    """Создаёт пользователя (и пространство, если не передано) напрямую в БД."""

    async def _make(
        email: str,
        role: Role = Role.RESEARCHER,
        workspace_id: uuid.UUID | None = None,
        ws_name: str = "Workspace",
    ) -> Account:
        async with get_sessionmaker()() as s, s.begin():
            if workspace_id is None:
                ws = Workspace(name=ws_name)
                s.add(ws)
                await s.flush()
                workspace_id = ws.id
            user = User(email=email, password_hash=hash_password(PASSWORD), display_name=email.split("@")[0])
            s.add(user)
            await s.flush()
            s.add(Membership(workspace_id=workspace_id, user_id=user.id, role=role))
            return Account(workspace_id, user.id, email, role)

    return _make


@pytest.fixture
def login(anon: Callable[[], httpx.AsyncClient]) -> Callable[[Account], Awaitable[httpx.AsyncClient]]:
    """Возвращает клиента с cookie сессии и заголовком CSRF."""

    async def _login(account: Account) -> httpx.AsyncClient:
        client = anon()
        response = await client.post("/auth/login", json={"email": account.email, "password": PASSWORD})
        assert response.status_code == 200, response.text
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        return client

    return _login
