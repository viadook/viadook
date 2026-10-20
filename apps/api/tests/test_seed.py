from sqlalchemy import func, select

from app.core.db import get_sessionmaker
from app.models import Client, Interview, InterviewStage, Project, RespondentLink, User, Workspace
from app.seed import seed


async def _counts() -> dict[str, int]:
    async with get_sessionmaker()() as s:
        return {
            model.__name__: (await s.scalar(select(func.count()).select_from(model))) or 0
            for model in (Workspace, User, Client, Project, Interview, InterviewStage, RespondentLink)
        }


async def test_seed_is_idempotent(anon, capsys):
    await seed()
    first = await _counts()
    assert first == {
        "Workspace": 2,
        "User": 4,
        "Client": 2,
        "Project": 2,
        "Interview": 3,
        "InterviewStage": 21,  # на интервью 3 этапа и 4 подэтапа, всего три интервью
        "RespondentLink": 1,
    }
    assert "/r/" in capsys.readouterr().out
    await seed()
    assert await _counts() == first
    assert "/r/" not in capsys.readouterr().out  # токен повторно не показывается

    client = anon()
    r = await client.post("/auth/login", json={"email": "researcher@demo.local", "password": "demo-password-1"})
    assert r.status_code == 200 and r.json()["workspace"]["name"] == "Демо" and r.json()["role"] == "researcher"
    # интервьюер видит только клиента своей команды
    me_client = anon()
    login = await me_client.post("/auth/login", json={"email": "school@demo.local", "password": "demo-password-1"})
    me_client.headers["X-CSRF-Token"] = login.json()["csrf_token"]
    visible = (await me_client.get("/clients")).json()["items"]
    assert [c["name"] for c in visible] == ["Школа безопасности"]
    r = await anon().post("/auth/login", json={"email": "outsider@demo.local", "password": "demo-password-1"})
    assert r.json()["workspace"]["name"] == "Чужое"
