"""Права: admin-действия недоступны researcher (403), без входа — 401, изменения без CSRF — 403."""

import uuid

import pytest

from app.models.enums import Role
from tests.factories import grant_client, tree


async def test_researcher_cannot_do_admin_actions(make_account, login):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    res_acc = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin_acc.workspace_id)
    admin, res = await login(admin_acc), await login(res_acc)
    t = await tree(admin)
    cid, pid, iid = t["client"]["id"], t["project"]["id"], t["interview"]["id"]
    await grant_client(res_acc, cid)
    invite = (await admin.post("/workspace/invites", json={"role": "researcher"})).json()

    # Архив и возврат
    for base in (f"/clients/{cid}", f"/projects/{pid}", f"/interviews/{iid}"):
        for action in ("archive", "unarchive"):
            r = await res.post(f"{base}/{action}")
            assert r.status_code == 403 and r.json()["code"] == "forbidden", (base, action)
    # Пространство
    assert (await res.get("/workspace/members")).status_code == 403
    assert (await res.patch(f"/workspace/members/{admin_acc.user_id}", json={"role": "researcher"})).status_code == 403
    assert (await res.delete(f"/workspace/members/{admin_acc.user_id}")).status_code == 403
    assert (await res.get("/workspace/invites")).status_code == 403
    assert (await res.post("/workspace/invites", json={"role": "admin"})).status_code == 403
    assert (await res.delete(f"/workspace/invites/{invite['id']}")).status_code == 403

    # Ничего не изменилось
    assert (await admin.get(f"/clients/{cid}")).json()["archived_at"] is None
    assert (await admin.get("/workspace/invites")).json()[0]["status"] == "pending"
    assert len((await admin.get("/workspace/members")).json()) == 2

    # А обычные действия researcher доступны
    assert (await res.get(f"/clients/{cid}")).status_code == 200
    # клиентов заводит администратор; в своём клиенте интервьюер создаёт проекты
    assert (await res.post("/clients", json={"name": "От интервьюера"})).status_code == 403
    assert (await res.post("/projects", json={"client_id": cid, "name": "Мой проект"})).status_code == 201
    assert (await res.get("/device-profiles")).status_code == 200


UNAUTH = [
    ("GET", "/auth/me"),
    ("GET", "/workspace/members"),
    ("PATCH", f"/workspace/members/{uuid.uuid4()}"),
    ("DELETE", f"/workspace/members/{uuid.uuid4()}"),
    ("GET", "/workspace/invites"),
    ("POST", "/workspace/invites"),
    ("DELETE", f"/workspace/invites/{uuid.uuid4()}"),
    ("GET", "/clients"),
    ("POST", "/clients"),
    ("GET", f"/clients/{uuid.uuid4()}"),
    ("PATCH", f"/clients/{uuid.uuid4()}"),
    ("POST", f"/clients/{uuid.uuid4()}/archive"),
    ("POST", f"/clients/{uuid.uuid4()}/unarchive"),
    ("GET", "/projects"),
    ("POST", "/projects"),
    ("GET", f"/projects/{uuid.uuid4()}"),
    ("PATCH", f"/projects/{uuid.uuid4()}"),
    ("POST", f"/projects/{uuid.uuid4()}/archive"),
    ("POST", f"/projects/{uuid.uuid4()}/unarchive"),
    ("GET", "/interviews"),
    ("POST", "/interviews"),
    ("GET", f"/interviews/{uuid.uuid4()}"),
    ("PATCH", f"/interviews/{uuid.uuid4()}"),
    ("POST", f"/interviews/{uuid.uuid4()}/archive"),
    ("POST", f"/interviews/{uuid.uuid4()}/unarchive"),
    ("POST", f"/interviews/{uuid.uuid4()}/respondent-link"),
    ("DELETE", f"/interviews/{uuid.uuid4()}/respondent-link"),
    ("GET", "/device-profiles"),
]


@pytest.mark.parametrize(("method", "path"), UNAUTH)
async def test_requires_login(anon, method, path):
    r = await anon().request(method, path)
    assert r.status_code == 401 and r.json()["code"] == "unauthorized"


async def test_csrf_required_on_changes(make_account, login):
    c = await login(await make_account("admin@example.com", Role.ADMIN))
    t = await tree(c)
    token = c.headers.pop("X-CSRF-Token")
    cid, pid, iid = t["client"]["id"], t["project"]["id"], t["interview"]["id"]
    changes = [
        ("POST", "/clients", {"name": "X"}),
        ("PATCH", f"/clients/{cid}", {"name": "X"}),
        ("POST", f"/clients/{cid}/archive", None),
        ("POST", "/projects", {"client_id": cid, "name": "X"}),
        ("PATCH", f"/projects/{pid}", {"name": "X"}),
        ("POST", "/interviews", {"project_id": pid, "title": "X", "device_profile_key": "computer"}),
        ("PATCH", f"/interviews/{iid}", {"title": "X"}),
        ("POST", f"/interviews/{iid}/respondent-link", None),
        ("DELETE", f"/interviews/{iid}/respondent-link", None),
        ("POST", "/workspace/invites", {"role": "researcher"}),
        ("DELETE", f"/workspace/invites/{uuid.uuid4()}", None),
        ("DELETE", f"/workspace/members/{uuid.uuid4()}", None),
    ]
    for method, path, body in changes:
        r = await c.request(method, path, json=body)
        assert r.status_code == 403 and r.json()["code"] == "csrf_invalid", (method, path)
    # Чтение CSRF не требует; с заголовком изменение проходит
    assert (await c.get(f"/clients/{cid}")).status_code == 200
    c.headers["X-CSRF-Token"] = token
    assert (await c.patch(f"/clients/{cid}", json={"name": "Y"})).status_code == 200
