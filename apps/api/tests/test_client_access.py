"""Команда клиента и учётные записи интервьюеров (ADR 0016): создание админом, временный пароль, доступ только к своим клиентам."""

import httpx

from app.models.enums import Role
from tests.conftest import PASSWORD
from tests.factories import SCRIPT, mk_client, mk_interview, mk_project, tree


async def two_clients(admin: httpx.AsyncClient) -> dict:
    a = await tree(admin)
    client_b = await mk_client(admin, "Клиент B")
    project_b = await mk_project(admin, client_b["id"], "Проект B", script=SCRIPT)
    interview_b = await mk_interview(admin, project_b["id"], "Интервью B")
    return {"a": a, "b": {"client": client_b, "project": project_b, "interview": interview_b}}


async def login_raw(anon, email: str, password: str) -> tuple[httpx.AsyncClient, httpx.Response]:
    client = anon()
    response = await client.post("/auth/login", json={"email": email, "password": password})
    if response.status_code == 200:
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return client, response


async def test_admin_creates_interviewer_with_temporary_password(make_account, login, anon):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    admin = await login(admin_acc)
    client = await mk_client(admin, "Школа безопасности")

    created = await admin.post(
        "/workspace/members",
        json={"email": " Ivan@Example.com ", "display_name": "Иван", "client_ids": [client["id"]]},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["email"] == "ivan@example.com" and body["role"] == "researcher"
    assert body["must_change_password"] is True and len(body["temporary_password"]) >= 10
    assert [c["name"] for c in body["clients"]] == ["Школа безопасности"]

    # повторная почта — конфликт; чужого/несуществующего клиента нет
    again = await admin.post("/workspace/members", json={"email": "ivan@example.com", "display_name": "Иван"})
    assert again.status_code == 409 and again.json()["code"] == "email_taken"
    ghost = await admin.post(
        "/workspace/members",
        json={"email": "x@example.com", "display_name": "X", "client_ids": ["00000000-0000-0000-0000-000000000001"]},
    )
    assert ghost.status_code == 404 and ghost.json()["code"] == "client_not_found"

    # временный пароль входит, но до смены пароля доступен только вход, «я», смена пароля и выход
    ivan, login_response = await login_raw(anon, "ivan@example.com", body["temporary_password"])
    assert login_response.status_code == 200 and login_response.json()["must_change_password"] is True
    assert (await ivan.get("/auth/me")).json()["must_change_password"] is True
    blocked = await ivan.get("/clients")
    assert blocked.status_code == 403 and blocked.json()["code"] == "password_change_required"

    wrong = await ivan.post(
        "/auth/change-password", json={"current_password": "not-it", "new_password": "a-new-password-1"}
    )
    assert wrong.status_code == 409 and wrong.json()["code"] == "wrong_password"
    short = await ivan.post(
        "/auth/change-password", json={"current_password": body["temporary_password"], "new_password": "short"}
    )
    assert short.status_code == 422
    done = await ivan.post(
        "/auth/change-password",
        json={"current_password": body["temporary_password"], "new_password": "a-new-password-1"},
    )
    assert done.status_code == 204
    assert (await ivan.get("/clients")).status_code == 200
    assert (await ivan.get("/auth/me")).json()["must_change_password"] is False
    # старый пароль больше не подходит, новый — да
    assert (await login_raw(anon, "ivan@example.com", body["temporary_password"]))[1].status_code == 401
    assert (await login_raw(anon, "ivan@example.com", "a-new-password-1"))[1].status_code == 200


async def test_researcher_sees_only_clients_of_his_team(make_account, login):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    admin = await login(admin_acc)
    t = await two_clients(admin)
    created = await admin.post(
        "/workspace/members",
        json={"email": "ivan@example.com", "display_name": "Иван", "client_ids": [t["a"]["client"]["id"]]},
    )
    assert created.status_code == 201
    # временный пароль нужно сменить; для проверки доступа берём готовую учётную запись
    ivan_acc = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin_acc.workspace_id)
    put = await admin.put(f"/clients/{t['a']['client']['id']}/members", json={"user_ids": [str(ivan_acc.user_id)]})
    assert put.status_code == 200 and [m["email"] for m in put.json()] == ["res@example.com"]
    ivan = await login(ivan_acc)

    # списки не содержат чужого
    clients = (await ivan.get("/clients")).json()["items"]
    assert [c["id"] for c in clients] == [t["a"]["client"]["id"]]
    assert [p["id"] for p in (await ivan.get("/projects")).json()["items"]] == [t["a"]["project"]["id"]]
    assert [i["id"] for i in (await ivan.get("/interviews")).json()["items"]] == [t["a"]["interview"]["id"]]
    summary = (await ivan.get("/interviews/summary")).json()
    assert summary["planned"] == 1

    # чужое — 404 на чтение, изменение и действия
    b = t["b"]
    iid_b = b["interview"]["id"]
    for path in (
        f"/clients/{b['client']['id']}",
        f"/projects/{b['project']['id']}",
        f"/interviews/{iid_b}",
        f"/interviews/{iid_b}/marks",
        f"/interviews/{iid_b}/results",
        f"/interviews/{iid_b}/state",
        f"/interviews/{iid_b}/manifest.json",
        f"/interviews/{iid_b}/marks.csv",
    ):
        assert (await ivan.get(path)).status_code == 404, path
    assert (await ivan.post(f"/interviews/{iid_b}/open")).status_code == 404
    assert (await ivan.post(f"/interviews/{iid_b}/respondent-link")).status_code == 404
    assert (await ivan.patch(f"/interviews/{iid_b}", json={"title": "X"})).status_code == 404
    assert (await ivan.patch(f"/projects/{b['project']['id']}", json={"name": "X"})).status_code == 404
    assert (await ivan.post("/projects", json={"client_id": b["client"]["id"], "name": "Новый"})).status_code == 404
    assert (
        await ivan.post(
            "/interviews", json={"project_id": b["project"]["id"], "title": "X", "device_profile_key": "computer"}
        )
    ).status_code == 404
    assert (await ivan.get("/interviews", params={"client_id": b["client"]["id"]})).json()["items"] == []

    # свой клиент работает, а завести клиента может только администратор
    assert (await ivan.get(f"/interviews/{t['a']['interview']['id']}")).status_code == 200
    assert (
        await ivan.post("/projects", json={"client_id": t["a"]["client"]["id"], "name": "Мой проект"})
    ).status_code == 201
    denied = await ivan.post("/clients", json={"name": "Самозванец"})
    assert denied.status_code == 403 and denied.json()["code"] == "forbidden"

    # убрали из команды — клиент исчез
    await admin.put(f"/clients/{t['a']['client']['id']}/members", json={"user_ids": []})
    assert (await ivan.get(f"/clients/{t['a']['client']['id']}")).status_code == 404
    assert (await ivan.get("/clients")).json()["items"] == []

    # администратор видит всё
    assert len((await admin.get("/clients")).json()["items"]) == 2


async def test_team_endpoints_are_admin_only_and_isolated(make_account, login):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    res_acc = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin_acc.workspace_id)
    outsider_acc = await make_account("out@example.com", Role.ADMIN, ws_name="Чужое")
    admin, res, outsider = await login(admin_acc), await login(res_acc), await login(outsider_acc)
    client = await mk_client(admin)
    cid = client["id"]

    assert (await res.get(f"/clients/{cid}/members")).status_code in (403, 404)
    assert (await res.put(f"/clients/{cid}/members", json={"user_ids": []})).status_code in (403, 404)
    assert (
        await res.post("/workspace/members", json={"email": "n@example.com", "display_name": "N"})
    ).status_code == 403
    assert (await res.post(f"/workspace/members/{admin_acc.user_id}/reset-password")).status_code == 403
    # другое пространство: клиент чужой, пользователь чужой
    assert (await outsider.get(f"/clients/{cid}/members")).status_code == 404
    assert (await outsider.put(f"/clients/{cid}/members", json={"user_ids": []})).status_code == 404
    bad = await admin.put(f"/clients/{cid}/members", json={"user_ids": [str(outsider_acc.user_id)]})
    assert bad.status_code == 404 and bad.json()["code"] == "user_not_found"
    # администратор не входит в команду клиента: он и так видит всех
    admin_in_team = await admin.put(f"/clients/{cid}/members", json={"user_ids": [str(admin_acc.user_id)]})
    assert admin_in_team.status_code == 404


async def test_reset_password_revokes_sessions(make_account, login, anon):
    admin_acc = await make_account("admin@example.com", Role.ADMIN)
    res_acc = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin_acc.workspace_id)
    admin, res = await login(admin_acc), await login(res_acc)
    assert (await res.get("/clients")).status_code == 200

    reset = await admin.post(f"/workspace/members/{res_acc.user_id}/reset-password")
    assert reset.status_code == 200
    temporary = reset.json()["temporary_password"]
    assert (await res.get("/clients")).status_code == 401  # прежняя сессия завершена
    assert (await login_raw(anon, "res@example.com", PASSWORD))[1].status_code == 401
    again, response = await login_raw(anon, "res@example.com", temporary)
    assert response.status_code == 200 and response.json()["must_change_password"] is True
    assert (await again.get("/clients")).status_code == 403

    # себе временный пароль не выдают: для этого форма смены пароля
    own = await admin.post(f"/workspace/members/{admin_acc.user_id}/reset-password")
    assert own.status_code == 409 and own.json()["code"] == "cannot_reset_self"


async def test_unauthenticated_member_endpoints(anon):
    c = anon()
    assert (await c.post("/workspace/members", json={"email": "a@b.c", "display_name": "A"})).status_code == 401
    assert (
        await c.post("/auth/change-password", json={"current_password": "x", "new_password": "y" * 12})
    ).status_code == 401
    assert (await c.get("/clients/00000000-0000-0000-0000-000000000001/members")).status_code == 401
