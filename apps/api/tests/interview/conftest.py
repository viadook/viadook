"""Фикстуры для тестов хода интервью: заглушка медиасервера, временное хранилище, фабрика интервью."""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta

import pytest
import pytest_asyncio

from app.core.clock import utcnow
from app.core.config import get_settings
from app.core.db import get_sessionmaker
from app.core.security import hash_token
from app.media import get_media_server
from app.media.fake import FakeMediaServer
from app.models import Client, ClientMember, Interview, InterviewSource, InterviewStage, Project, RespondentLink
from app.models.enums import InterviewStatus, Role, Source
from app.storage import get_storage
from tests.conftest import Account

PROFILE = {
    "profile": "computer",
    "devices": [{"device": "computer", "sources": ["camera", "microphone", "screen"]}],
}


@pytest.fixture(autouse=True)
def media() -> FakeMediaServer:
    fake = get_media_server()
    assert isinstance(fake, FakeMediaServer)
    fake.rooms.clear()
    fake.egresses.clear()
    fake.deleted_rooms.clear()
    fake.issued_tokens.clear()
    return fake


@pytest.fixture(autouse=True)
def storage_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("UX_RECORDINGS_DIR", str(tmp_path))
    monkeypatch.setenv("UX_ROOM_CLOSE_DELAY_SECONDS", "0")
    get_settings.cache_clear()
    get_storage.cache_clear()
    yield tmp_path
    get_settings.cache_clear()
    get_storage.cache_clear()


@dataclass
class Seeded:
    interview_id: uuid.UUID
    project_id: uuid.UUID
    client_id: uuid.UUID
    stage_ids: list[uuid.UUID]
    link_token: str


@pytest_asyncio.fixture
async def seed_interview() -> Callable[..., Awaitable[Seeded]]:
    async def _seed(account: Account, *, status: InterviewStatus = InterviewStatus.PLANNED, profile=PROFILE) -> Seeded:
        async with get_sessionmaker()() as s, s.begin():
            client = Client(
                workspace_id=account.workspace_id, name=f"c-{uuid.uuid4().hex[:6]}", created_by=account.user_id
            )
            s.add(client)
            await s.flush()
            if account.role != Role.ADMIN:
                s.add(ClientMember(workspace_id=account.workspace_id, client_id=client.id, user_id=account.user_id))
            project = Project(
                workspace_id=account.workspace_id,
                client_id=client.id,
                name="p",
                created_by=account.user_id,
                script_template=[],
            )
            s.add(project)
            await s.flush()
            interview_id = uuid.uuid4()
            interview = Interview(
                id=interview_id,
                workspace_id=account.workspace_id,
                project_id=project.id,
                title="Интервью",
                status=status,
                device_profile_key=profile["profile"],
                required_sources=profile,
                created_by=account.user_id,
                livekit_room=f"interview-{interview_id}",
            )
            s.add(interview)
            await s.flush()
            for dev in profile["devices"]:
                for src in dev["sources"]:
                    s.add(
                        InterviewSource(
                            workspace_id=account.workspace_id,
                            interview_id=interview_id,
                            device_key=dev["device"],
                            source=Source(src),
                        )
                    )
            stages = [
                InterviewStage(
                    workspace_id=account.workspace_id, interview_id=interview_id, position=0, title="Задача 1"
                ),
            ]
            s.add_all(stages)
            await s.flush()
            sub = InterviewStage(
                workspace_id=account.workspace_id,
                interview_id=interview_id,
                parent_id=stages[0].id,
                position=0,
                title="Шаг 1",
            )
            s.add(sub)
            second = InterviewStage(
                workspace_id=account.workspace_id, interview_id=interview_id, position=1, title="Задача 2"
            )
            s.add(second)
            await s.flush()
            sub2 = InterviewStage(
                workspace_id=account.workspace_id,
                interview_id=interview_id,
                parent_id=second.id,
                position=0,
                title="Шаг 2",
            )
            s.add(sub2)
            await s.flush()
            token = f"link-{uuid.uuid4().hex}"
            s.add(
                RespondentLink(
                    workspace_id=account.workspace_id,
                    interview_id=interview_id,
                    token_hash=hash_token(token),
                    created_by=account.user_id,
                    expires_at=utcnow() + timedelta(days=7),
                )
            )
            return Seeded(interview_id, project.id, client.id, [stages[0].id, sub.id, second.id, sub2.id], token)

    return _seed
