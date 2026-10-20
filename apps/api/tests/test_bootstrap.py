"""Первый запуск на сервере: администратор создаётся один раз из переменных окружения."""

from sqlalchemy import select

from app.bootstrap import bootstrap
from app.core.db import get_sessionmaker
from app.models import Membership, User
from app.models.enums import Role


async def test_bootstrap_creates_admin_once(monkeypatch, anon):
    monkeypatch.setenv("UX_BOOTSTRAP_ADMIN_EMAIL", "Boss@Example.com")
    monkeypatch.setenv("UX_BOOTSTRAP_ADMIN_PASSWORD", "temporary-pass-1")
    monkeypatch.setenv("UX_BOOTSTRAP_WORKSPACE", "Школа")
    assert "создан администратор boss@example.com" in await bootstrap()
    assert "пользователи уже есть" in await bootstrap()  # повторный запуск ничего не делает

    async with get_sessionmaker()() as db:
        user = await db.scalar(select(User).where(User.email == "boss@example.com"))
        assert user is not None and user.must_change_password is True
        membership = await db.scalar(select(Membership).where(Membership.user_id == user.id))
        assert membership is not None and membership.role == Role.ADMIN

    # вход с временным паролем работает, до смены пароля доступна только смена
    client = anon()
    login = await client.post("/auth/login", json={"email": "boss@example.com", "password": "temporary-pass-1"})
    assert login.status_code == 200 and login.json()["must_change_password"] is True
    assert login.json()["role"] == "admin" and login.json()["workspace"]["name"] == "Школа"


async def test_bootstrap_skips_without_variables(monkeypatch):
    monkeypatch.delenv("UX_BOOTSTRAP_ADMIN_EMAIL", raising=False)
    monkeypatch.delenv("UX_BOOTSTRAP_ADMIN_PASSWORD", raising=False)
    assert "пропуск" in await bootstrap()
