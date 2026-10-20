"""Демо-данные для ручной проверки: `uv run python -m app.seed` (идемпотентно, можно запускать повторно).

Пароль и адреса — демонстрационные, не секретны. Токен ссылки респондента показывается только при выпуске,
поэтому при повторном запуске существующая ссылка остаётся; новую выпускает флаг `--reissue`.
"""

import asyncio
import sys
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import utcnow
from app.core.config import Settings, get_settings
from app.core.db import get_engine, get_sessionmaker
from app.core.security import hash_password
from app.deps import Principal
from app.models import Client, ClientMember, Interview, Membership, Project, RespondentLink, User, Workspace
from app.models.enums import Role
from app.schemas.clients import ClientCreate
from app.schemas.interviews import InterviewCreate
from app.schemas.projects import ProjectCreate, StageIn
from app.services import clients as clients_service
from app.services import interviews as interviews_service
from app.services import projects as projects_service

DEMO_PASSWORD = "demo-password-1"  # noqa: S105 - демо-пароль из задания, не секрет

SCRIPT = [
    {"title": "Введение", "children": [{"title": "Знакомство"}, {"title": "Согласие на запись"}]},
    {"title": "Задачи", "children": [{"title": "Регистрация"}, {"title": "Оформление заказа"}]},
    {"title": "Завершение", "children": []},
]


async def _workspace(db: AsyncSession, name: str) -> Workspace:
    ws = await db.scalar(select(Workspace).where(Workspace.name == name))
    if ws is None:
        ws = Workspace(name=name)
        db.add(ws)
        await db.flush()
    return ws


async def _user(db: AsyncSession, ws: Workspace, email: str, name: str, role: Role) -> Principal:
    user = await db.scalar(select(User).where(User.email == email))
    if user is None:
        user = User(email=email, password_hash=hash_password(DEMO_PASSWORD), display_name=name)
        db.add(user)
        await db.flush()
    membership = await db.scalar(
        select(Membership).where(Membership.workspace_id == ws.id, Membership.user_id == user.id)
    )
    if membership is None:
        db.add(Membership(workspace_id=ws.id, user_id=user.id, role=role))
    elif membership.removed_at is not None or membership.role != role:
        membership.removed_at = None
        membership.role = role
    await db.flush()
    # Principal нужен сервисам; сессия здесь не создаётся
    return Principal(
        user_id=user.id,
        workspace_id=ws.id,
        role=role,
        display_name=user.display_name,
        email=user.email,
        session_id=uuid.uuid4(),
        csrf_token="",
    )


async def _join_team(db: AsyncSession, client: Client, who: Principal) -> None:
    """Интервьюер входит в команду клиента и видит его проекты и интервью (ADR 0016)."""
    exists = await db.scalar(
        select(ClientMember.id).where(ClientMember.client_id == client.id, ClientMember.user_id == who.user_id)
    )
    if exists is None:
        db.add(ClientMember(workspace_id=client.workspace_id, client_id=client.id, user_id=who.user_id))
        await db.flush()


async def _client(db: AsyncSession, who: Principal, name: str) -> Client:
    client = await db.scalar(
        select(Client).where(Client.workspace_id == who.workspace_id, Client.name == name, Client.archived_at.is_(None))
    )
    return client or await clients_service.create_client(db, who, ClientCreate(name=name))


async def _project(db: AsyncSession, who: Principal, client: Client, name: str) -> Project:
    project = await db.scalar(
        select(Project).where(Project.client_id == client.id, Project.name == name, Project.archived_at.is_(None))
    )
    if project is None:
        created = await projects_service.create_project(
            db,
            who,
            ProjectCreate(
                client_id=client.id,
                name=name,
                description="Проверка сценариев регистрации и заказа в мобильном приложении",
                script_template=[StageIn.model_validate(s) for s in SCRIPT],
            ),
        )
        project = await db.get(Project, created.id)
    assert project is not None
    return project


async def _interview(db: AsyncSession, who: Principal, project: Project, title: str) -> Interview:
    interview = await db.scalar(select(Interview).where(Interview.project_id == project.id, Interview.title == title))
    if interview is None:
        created = await interviews_service.create_interview(
            db, who, InterviewCreate(project_id=project.id, title=title, device_profile_key="computer")
        )
        interview = await db.get(Interview, created.id)
    assert interview is not None
    return interview


async def _ensure_link(
    db: AsyncSession, settings: Settings, who: Principal, interview: Interview, reissue: bool
) -> None:
    now = utcnow()
    active = await db.scalar(
        select(RespondentLink).where(
            RespondentLink.interview_id == interview.id,
            RespondentLink.revoked_at.is_(None),
            RespondentLink.expires_at > now,
        )
    )
    if active is not None and not reissue:
        print(f"Ссылка уже выпущена, токен виден один раз; --reissue выпустит новую: {interview.title}")
        return
    issued = await interviews_service.issue_respondent_link(db, settings, who, interview.id)
    print(f"Ссылка респондента для «{interview.title}»: {issued.url}")


async def seed(reissue: bool = False) -> None:
    settings = get_settings()
    async with get_sessionmaker()() as db, db.begin():
        demo = await _workspace(db, "Демо")
        admin = await _user(db, demo, "admin@demo.local", "Анна Админова", Role.ADMIN)
        researcher = await _user(db, demo, "researcher@demo.local", "Игорь Интервьюеров", Role.RESEARCHER)
        school_interviewer = await _user(db, demo, "school@demo.local", "Светлана Школьная", Role.RESEARCHER)
        other = await _workspace(db, "Чужое")
        await _user(db, other, "outsider@demo.local", "Олег Посторонний", Role.ADMIN)

        client = await _client(db, admin, "Демо-клиент")
        project = await _project(db, admin, client, "Юзабилити-тест приложения")
        with_link = await _interview(db, admin, project, "Интервью 1 (со ссылкой)")
        await _interview(db, admin, project, "Интервью 2 (без ссылки)")
        await _ensure_link(db, settings, admin, with_link, reissue)
        await _join_team(db, client, researcher)

        # Второй клиент со своей командой: интервьюер первого его не видит, и наоборот
        school = await _client(db, admin, "Школа безопасности")
        school_project = await _project(db, admin, school, "Опрос родителей")
        await _interview(db, admin, school_project, "Интервью школы 1")
        await _join_team(db, school, school_interviewer)

    print(
        f"Готово. Входы: admin@demo.local, researcher@demo.local, school@demo.local, outsider@demo.local; пароль: {DEMO_PASSWORD}"
    )


async def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    try:
        await seed(reissue="--reissue" in sys.argv)
    finally:
        await get_engine().dispose()


if __name__ == "__main__":
    asyncio.run(main())
