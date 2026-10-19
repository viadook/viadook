"""Изоляция пространств: ресурс пространства A для пользователя B не существует (404), в списках его нет."""

import uuid

from app.models.enums import Role
from tests.factories import mk_client, mk_interview, mk_project, tree


async def _two(make_account, login):
    a = await login(await make_account("a@example.com", Role.ADMIN, ws_name="A"))
    b = await login(await make_account("b@example.com", Role.ADMIN, ws_name="B"))
    return a, b


async def test_clients_isolated(make_account, login):
    a, b = await _two(make_account, login)
    cid = (await mk_client(a, "Секрет"))["id"]
    assert (await b.get(f"/clients/{cid}")).status_code == 404
    assert (await b.patch(f"/clients/{cid}", json={"name": "Взлом"})).status_code == 404
    assert (await b.post(f"/clients/{cid}/archive")).status_code == 404
    assert (await b.post(f"/clients/{cid}/unarchive")).status_code == 404
    assert (await b.get("/clients", params={"include_archived": True})).json()["items"] == []
    assert (await a.get(f"/clients/{cid}")).json()["name"] == "Секрет"  # не изменился


async def test_projects_isolated(make_account, login):
    a, b = await _two(make_account, login)
    t = await tree(a)
    pid, cid = t["project"]["id"], t["client"]["id"]
    assert (await b.get(f"/projects/{pid}")).status_code == 404
    assert (await b.patch(f"/projects/{pid}", json={"name": "Взлом"})).status_code == 404
    assert (await b.post(f"/projects/{pid}/archive")).status_code == 404
    assert (await b.post(f"/projects/{pid}/unarchive")).status_code == 404
    assert (await b.get("/projects", params={"include_archived": True})).json()["items"] == []
    assert (await b.get("/projects", params={"client_id": cid})).json()["items"] == []
    # Составной ключ: проект в клиенте чужого пространства создать нельзя
    r = await b.post("/projects", json={"client_id": cid, "name": "Подсадка"})
    assert r.status_code == 404
    assert (await a.get("/projects")).json()["items"][0]["name"] == "Проект"


async def test_interviews_isolated(make_account, login):
    a, b = await _two(make_account, login)
    t = await tree(a)
    iid, pid, cid = t["interview"]["id"], t["project"]["id"], t["client"]["id"]
    assert (await b.get(f"/interviews/{iid}")).status_code == 404
    assert (await b.patch(f"/interviews/{iid}", json={"title": "Взлом"})).status_code == 404
    assert (await b.post(f"/interviews/{iid}/archive")).status_code == 404
    assert (await b.post(f"/interviews/{iid}/unarchive")).status_code == 404
    assert (await b.get("/interviews", params={"include_archived": True})).json()["items"] == []
    assert (await b.get("/interviews", params={"project_id": pid})).json()["items"] == []
    assert (await b.get("/interviews", params={"client_id": cid})).json()["items"] == []
    # Составной ключ: интервью в проекте чужого пространства создать нельзя
    r = await b.post("/interviews", json={"project_id": pid, "title": "Подсадка", "device_profile_key": "computer"})
    assert r.status_code == 404
    assert (await a.get(f"/interviews/{iid}")).json()["title"] == "Интервью"


async def test_respondent_link_isolated(make_account, login):
    a, b = await _two(make_account, login)
    iid = (await tree(a))["interview"]["id"]
    assert (await a.post(f"/interviews/{iid}/respondent-link")).status_code == 201
    assert (await b.post(f"/interviews/{iid}/respondent-link")).status_code == 404
    assert (await b.delete(f"/interviews/{iid}/respondent-link")).status_code == 404
    # Ссылка A не отозвана чужой попыткой
    assert (await a.get(f"/interviews/{iid}")).json()["respondent_link"] is not None


async def test_workspace_resources_isolated(make_account, login):
    a_acc = await make_account("a@example.com", Role.ADMIN, ws_name="A")
    a_res = await make_account("ares@example.com", Role.RESEARCHER, workspace_id=a_acc.workspace_id)
    a = await login(a_acc)
    b = await login(await make_account("b@example.com", Role.ADMIN, ws_name="B"))
    invite = (await a.post("/workspace/invites", json={"role": "researcher"})).json()

    assert (await b.delete(f"/workspace/invites/{invite['id']}")).status_code == 404
    assert (await b.get("/workspace/invites")).json() == []
    assert {m["email"] for m in (await b.get("/workspace/members")).json()} == {"b@example.com"}
    assert (await b.patch(f"/workspace/members/{a_res.user_id}", json={"role": "admin"})).status_code == 404
    assert (await b.delete(f"/workspace/members/{a_res.user_id}")).status_code == 404
    assert (await b.delete(f"/workspace/members/{uuid.uuid4()}")).status_code == 404
    # Приглашение A осталось действующим
    assert (await a.get("/workspace/invites")).json()[0]["status"] == "pending"
    members = (await a.get("/workspace/members")).json()
    assert {m["email"]: m["role"] for m in members}["ares@example.com"] == "researcher"


async def test_cursor_cannot_leak_other_workspace(make_account, login):
    a, b = await _two(make_account, login)
    await mk_client(a, "A1")
    await mk_client(a, "A2")
    page = (await a.get("/clients", params={"limit": 1})).json()
    assert page["next_cursor"]
    assert (await b.get("/clients", params={"limit": 1, "cursor": page["next_cursor"]})).json()["items"] == []
    project = await mk_project(b, (await mk_client(b, "B1"))["id"])
    assert (await mk_interview(b, project["id"]))["client"]["name"] == "B1"
