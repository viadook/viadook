import uuid
from datetime import timedelta

from sqlalchemy import select

from app.core.clock import set_clock, utcnow
from app.core.db import get_sessionmaker
from app.core.security import hash_token
from app.models import Interview, InterviewSource, InterviewStage, RespondentLink
from app.models.enums import InterviewStatus, Role, SourceState
from tests.factories import grant_client, mk_client, mk_interview, mk_project, set_status, tree


async def _admin(make_account, login, email="admin@example.com"):
    account = await make_account(email, Role.ADMIN)
    return account, await login(account)


async def test_device_profiles(make_account, login):
    _, c = await _admin(make_account, login)
    r = await c.get("/device-profiles")
    assert r.status_code == 200
    by_key = {p["key"]: p for p in r.json()}
    assert set(by_key) == {"computer", "computer_phone_camera", "mobile_app"}
    assert by_key["computer"]["available"] is True and by_key["computer"]["title"] == "Компьютер"
    assert by_key["computer"]["devices"] == [{"device": "computer", "sources": ["camera", "microphone", "screen"]}]
    assert by_key["computer_phone_camera"]["available"] is False and by_key["mobile_app"]["available"] is False


async def test_create_interview_snapshot_sources_stages(make_account, login):
    _, c = await _admin(make_account, login)
    t = await tree(c)
    i = t["interview"]
    assert i["status"] == "planned" and i["lead"] is None and i["respondent_link"] is None
    assert i["required_sources"] == {
        "profile": "computer",
        "devices": [{"device": "computer", "sources": ["camera", "microphone", "screen"]}],
    }
    assert i["client"]["id"] == t["client"]["id"] and i["project"]["id"] == t["project"]["id"]
    assert [s["title"] for s in i["stages"]] == ["Введение", "Задачи"]
    assert [s["title"] for s in i["stages"][0]["children"]] == ["Знакомство", "Согласие"]
    assert [s["position"] for s in i["stages"][0]["children"]] == [0, 1]
    assert i["stages"][1]["children"] == []

    async with get_sessionmaker()() as s:
        row = await s.get(Interview, uuid.UUID(i["id"]))
        assert row is not None and row.livekit_room == f"interview-{i['id']}"
        sources = (await s.scalars(select(InterviewSource).where(InterviewSource.interview_id == row.id))).all()
        assert {(x.device_key, x.source.value) for x in sources} == {
            ("computer", "camera"),
            ("computer", "microphone"),
            ("computer", "screen"),
        }
        assert all(x.state == SourceState.ABSENT for x in sources)
        stages = (await s.scalars(select(InterviewStage).where(InterviewStage.interview_id == row.id))).all()
        assert len(stages) == 4  # 2 этапа + 2 подэтапа
        parent = next(x for x in stages if x.title == "Введение")
        assert {x.title for x in stages if x.parent_id == parent.id} == {"Знакомство", "Согласие"}


async def test_profile_unavailable(make_account, login):
    _, c = await _admin(make_account, login)
    project = await mk_project(c, (await mk_client(c))["id"])
    for key in ("computer_phone_camera", "mobile_app", "no_such_profile"):
        r = await c.post("/interviews", json={"project_id": project["id"], "title": "T", "device_profile_key": key})
        assert r.status_code == 422 and r.json()["code"] == "profile_unavailable"


async def test_script_is_a_copy(make_account, login):
    _, c = await _admin(make_account, login)
    t = await tree(c)
    r = await c.patch(f"/projects/{t['project']['id']}", json={"script_template": [{"title": "Новый"}]})
    assert r.status_code == 200
    again = (await c.get(f"/interviews/{t['interview']['id']}")).json()
    assert [s["title"] for s in again["stages"]] == ["Введение", "Задачи"]
    # Новое интервью получает уже новый шаблон
    fresh = await mk_interview(c, t["project"]["id"], "Свежее")
    assert [s["title"] for s in fresh["stages"]] == ["Новый"]


async def test_patch_only_while_planned(make_account, login):
    _, c = await _admin(make_account, login)
    t = await tree(c)
    iid = t["interview"]["id"]
    r = await c.patch(
        f"/interviews/{iid}",
        json={"title": "Новое название", "stages": [{"title": "Один", "children": [{"title": "a"}]}]},
    )
    assert r.status_code == 200
    assert r.json()["title"] == "Новое название"
    assert [s["title"] for s in r.json()["stages"]] == ["Один"]
    assert [s["title"] for s in r.json()["stages"][0]["children"]] == ["a"]
    # Название отдельно не трогает сценарий
    r = await c.patch(f"/interviews/{iid}", json={"title": "Ещё"})
    assert [s["title"] for s in r.json()["stages"]] == ["Один"]
    async with get_sessionmaker()() as s:  # старые этапы удалены, а не накоплены
        count = len(
            (await s.scalars(select(InterviewStage).where(InterviewStage.interview_id == uuid.UUID(iid)))).all()
        )
        assert count == 2

    for status in (InterviewStatus.WAITING, InterviewStatus.RUNNING, InterviewStatus.PAUSED, InterviewStatus.FINISHED):
        await set_status(iid, status)
        r = await c.patch(f"/interviews/{iid}", json={"title": "Нельзя"})
        assert r.status_code == 409 and r.json()["code"] == "invalid_state"
        assert (await c.get(f"/interviews/{iid}")).json()["title"] == "Ещё"


async def test_list_filters_and_lead(make_account, login):
    admin, c = await _admin(make_account, login)
    c1, c2 = await mk_client(c, "C1"), await mk_client(c, "C2")
    p1, p2 = await mk_project(c, c1["id"], "P1"), await mk_project(c, c2["id"], "P2")
    i1, i2 = await mk_interview(c, p1["id"], "I1"), await mk_interview(c, p2["id"], "I2")
    await set_status(i2["id"], InterviewStatus.RUNNING, admin.user_id)

    def ids(r):
        return [x["id"] for x in r.json()["items"]]

    assert set(ids(await c.get("/interviews"))) == {i1["id"], i2["id"]}
    assert ids(await c.get("/interviews", params={"project_id": p1["id"]})) == [i1["id"]]
    assert ids(await c.get("/interviews", params={"client_id": c2["id"]})) == [i2["id"]]
    assert ids(await c.get("/interviews", params={"status": "running"})) == [i2["id"]]
    assert ids(await c.get("/interviews", params={"status": "paused"})) == []
    running = (await c.get("/interviews", params={"status": "running"})).json()["items"][0]
    assert running["lead"] == {"id": str(admin.user_id), "display_name": "admin"}
    assert running["client"]["name"] == "C2" and running["project"]["name"] == "P2"
    planned = (await c.get("/interviews", params={"status": "planned"})).json()["items"][0]
    assert planned["lead"] is None

    assert (await c.get("/interviews", params={"status": "bogus"})).status_code == 422


async def test_archive_unarchive_interview(make_account, login):
    _, c = await _admin(make_account, login)
    t = await tree(c)
    iid = t["interview"]["id"]
    r = await c.post(f"/interviews/{iid}/archive")
    assert r.status_code == 200 and r.json()["archived_at"] is not None
    assert (await c.get("/interviews")).json()["items"] == []
    assert len((await c.get("/interviews", params={"include_archived": True})).json()["items"]) == 1
    assert (await c.post(f"/interviews/{iid}/unarchive")).json()["archived_at"] is None
    await set_status(iid, InterviewStatus.RUNNING)
    r = await c.post(f"/interviews/{iid}/archive")
    assert r.status_code == 409 and r.json()["code"] == "interview_in_progress"


async def test_no_interview_in_archived_project(make_account, login):
    _, c = await _admin(make_account, login)
    t = await tree(c)
    await c.post(f"/projects/{t['project']['id']}/archive")
    r = await c.post(
        "/interviews", json={"project_id": t["project"]["id"], "title": "T", "device_profile_key": "computer"}
    )
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"
    # Интервью архивного проекта скрыто из списка по умолчанию
    assert (await c.get("/interviews")).json()["items"] == []


async def test_respondent_link_issue_reissue_revoke(make_account, login):
    _, c = await _admin(make_account, login)
    iid = (await tree(c))["interview"]["id"]
    first = await c.post(f"/interviews/{iid}/respondent-link")
    assert first.status_code == 201
    token1 = first.json()["token"]
    assert first.json()["url"] == f"http://localhost:3000/r/{token1}"

    detail = (await c.get(f"/interviews/{iid}")).json()
    assert detail["respondent_link"]["expired"] is False
    assert token1 not in str(detail)

    second = await c.post(f"/interviews/{iid}/respondent-link")
    token2 = second.json()["token"]
    assert token1 != token2
    async with get_sessionmaker()() as s:
        links = (await s.scalars(select(RespondentLink).order_by(RespondentLink.created_at))).all()
        assert len(links) == 2
        assert links[0].token_hash == hash_token(token1) and links[0].revoked_at is not None
        assert links[1].token_hash == hash_token(token2) and links[1].revoked_at is None
        assert links[1].expires_at - links[1].created_at == timedelta(days=7)

    assert (await c.delete(f"/interviews/{iid}/respondent-link")).status_code == 204
    assert (await c.get(f"/interviews/{iid}")).json()["respondent_link"] is None
    async with get_sessionmaker()() as s:
        assert all(link.revoked_at is not None for link in (await s.scalars(select(RespondentLink))).all())


async def test_respondent_link_expiry_flag(make_account, login):
    _, c = await _admin(make_account, login)
    iid = (await tree(c))["interview"]["id"]
    issued = (await c.post(f"/interviews/{iid}/respondent-link")).json()
    future = utcnow() + timedelta(days=8)
    set_clock(lambda: future)
    # Сессия админа живёт 14 дней, поэтому запрос проходит
    detail = (await c.get(f"/interviews/{iid}")).json()
    assert detail["respondent_link"]["expired"] is True
    assert detail["respondent_link"]["expires_at"] == issued["expires_at"]


async def test_respondent_link_state_rules(make_account, login):
    _, c = await _admin(make_account, login)
    iid = (await tree(c))["interview"]["id"]
    await set_status(iid, InterviewStatus.FINISHED)
    r = await c.post(f"/interviews/{iid}/respondent-link")
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"
    await set_status(iid, InterviewStatus.PLANNED)
    await c.post(f"/interviews/{iid}/archive")
    r = await c.post(f"/interviews/{iid}/respondent-link")
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"
    assert (await c.delete(f"/interviews/{iid}/respondent-link")).status_code == 409


async def test_researcher_can_manage_interviews_and_links(make_account, login):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    res_acc = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin_acc.workspace_id)
    t = await tree(await login(admin_acc))
    await grant_client(res_acc, t["client"]["id"])
    c = await login(res_acc)
    iid = t["interview"]["id"]
    assert (await c.patch(f"/interviews/{iid}", json={"title": "X"})).status_code == 200
    assert (await c.post(f"/interviews/{iid}/respondent-link")).status_code == 201
