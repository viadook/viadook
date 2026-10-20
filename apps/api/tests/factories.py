"""Помощники тестов: создание ресурсов через API и прямая правка статуса интервью (переходы — не в этом задании)."""

import uuid

import httpx
from sqlalchemy import update

from app.core.db import get_sessionmaker
from app.models import ClientMember, Interview
from app.models.enums import InterviewStatus

SCRIPT = [
    {"title": "Введение", "children": [{"title": "Знакомство"}, {"title": "Согласие"}]},
    {"title": "Задачи", "children": []},
]


async def mk_client(c: httpx.AsyncClient, name: str = "Клиент") -> dict:
    r = await c.post("/clients", json={"name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def mk_project(c: httpx.AsyncClient, client_id: str, name: str = "Проект", script: list | None = None) -> dict:
    r = await c.post("/projects", json={"client_id": client_id, "name": name, "script_template": script or []})
    assert r.status_code == 201, r.text
    return r.json()


async def mk_interview(
    c: httpx.AsyncClient, project_id: str, title: str = "Интервью", profile: str = "computer"
) -> dict:
    r = await c.post("/interviews", json={"project_id": project_id, "title": title, "device_profile_key": profile})
    assert r.status_code == 201, r.text
    return r.json()


async def set_status(interview_id: str, status: InterviewStatus, lead_user_id: uuid.UUID | None = None) -> None:
    async with get_sessionmaker()() as s, s.begin():
        await s.execute(
            update(Interview)
            .where(Interview.id == uuid.UUID(interview_id))
            .values(status=status, lead_user_id=lead_user_id)
        )


async def tree(c: httpx.AsyncClient) -> dict:
    """Клиент → проект → интервью в пространстве клиента `c`."""
    client = await mk_client(c)
    project = await mk_project(c, client["id"], script=SCRIPT)
    interview = await mk_interview(c, project["id"])
    return {"client": client, "project": project, "interview": interview}


async def grant_client(account, client_id) -> None:
    """Включить интервьюера в команду клиента (администратору не нужно: он видит всех)."""
    async with get_sessionmaker()() as s, s.begin():
        s.add(
            ClientMember(
                workspace_id=account.workspace_id, client_id=uuid.UUID(str(client_id)), user_id=account.user_id
            )
        )
