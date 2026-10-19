from datetime import timedelta

from sqlalchemy import select

from app.core.clock import set_clock, utcnow
from app.core.db import get_sessionmaker
from app.core.security import hash_token
from app.models import WorkspaceInvite
from app.models.enums import Role

NEW_PASSWORD = "long-enough-pass"


async def test_members_list(make_account, login):
    admin = await make_account("admin@example.com", Role.ADMIN)
    await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin.workspace_id)
    await make_account("other@example.com")  # другое пространство
    r = await (await login(admin)).get("/workspace/members")
    assert r.status_code == 200
    assert {m["email"]: m["role"] for m in r.json()} == {"admin@example.com": "admin", "res@example.com": "researcher"}


async def test_invite_flow_create_accept_login(make_account, login, anon):
    admin = await make_account("admin@example.com", Role.ADMIN)
    c = await login(admin)
    r = await c.post("/workspace/invites", json={"role": "researcher"})
    assert r.status_code == 201
    body = r.json()
    token = body["token"]
    assert body["url"] == f"http://localhost:3000/invite/{token}"
    assert body["status"] == "pending"

    # В базе только хеш; в списке токена нет
    async with get_sessionmaker()() as s:
        invite = await s.scalar(select(WorkspaceInvite))
        assert invite is not None and invite.token_hash == hash_token(token) and invite.token_hash != token
    listed = (await c.get("/workspace/invites")).json()
    assert len(listed) == 1 and "token" not in listed[0] and listed[0]["id"] == body["id"]

    new = anon()
    info = await new.get(f"/auth/invites/{token}")
    assert info.status_code == 200 and info.json()["role"] == "researcher"
    accepted = await new.post(
        "/auth/accept-invite",
        json={"token": token, "email": "new@example.com", "password": NEW_PASSWORD, "display_name": "Новый"},
    )
    assert accepted.status_code == 200 and accepted.json()["role"] == "researcher"

    again = await anon().post("/auth/login", json={"email": "new@example.com", "password": NEW_PASSWORD})
    assert again.status_code == 200 and again.json()["workspace"]["id"] == str(admin.workspace_id)

    members = {m["email"] for m in (await c.get("/workspace/members")).json()}
    assert "new@example.com" in members
    assert (await c.get("/workspace/invites")).json()[0]["status"] == "accepted"
    # Принятое повторно использовать нельзя
    reuse = await anon().get(f"/auth/invites/{token}")
    assert reuse.status_code == 404 and reuse.json()["code"] == "invite_invalid"


async def test_revoked_invite_is_invalid(make_account, login, anon):
    c = await login(await make_account("admin@example.com", Role.ADMIN))
    created = (await c.post("/workspace/invites", json={"role": "researcher"})).json()
    assert (await c.delete(f"/workspace/invites/{created['id']}")).status_code == 204
    r = await anon().get(f"/auth/invites/{created['token']}")
    assert r.status_code == 404 and r.json()["code"] == "invite_invalid"
    assert (await c.get("/workspace/invites")).json() == []


async def test_expired_invite_is_invalid(make_account, login, anon):
    c = await login(await make_account("admin@example.com", Role.ADMIN))
    created = (await c.post("/workspace/invites", json={"role": "admin"})).json()
    future = utcnow() + timedelta(days=8)
    set_clock(lambda: future)
    r = await anon().post(
        "/auth/accept-invite",
        json={"token": created["token"], "email": "late@example.com", "password": NEW_PASSWORD, "display_name": "L"},
    )
    assert r.status_code == 404 and r.json()["code"] == "invite_invalid"


async def test_cannot_revoke_accepted_invite(make_account, login, anon):
    c = await login(await make_account("admin@example.com", Role.ADMIN))
    created = (await c.post("/workspace/invites", json={"role": "researcher"})).json()
    await anon().post(
        "/auth/accept-invite",
        json={"token": created["token"], "email": "n@example.com", "password": NEW_PASSWORD, "display_name": "N"},
    )
    r = await c.delete(f"/workspace/invites/{created['id']}")
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"


async def test_change_role_and_last_admin(make_account, login):
    admin = await make_account("admin@example.com", Role.ADMIN)
    res = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin.workspace_id)
    c = await login(admin)

    r = await c.patch(f"/workspace/members/{admin.user_id}", json={"role": "researcher"})
    assert r.status_code == 409 and r.json()["code"] == "last_admin"

    r = await c.patch(f"/workspace/members/{res.user_id}", json={"role": "admin"})
    assert r.status_code == 200 and r.json()["role"] == "admin"
    # Теперь админов двое: понизить себя можно, права берутся из членства при каждом запросе
    r = await c.patch(f"/workspace/members/{admin.user_id}", json={"role": "researcher"})
    assert r.status_code == 200 and r.json()["role"] == "researcher"
    assert (await c.get("/workspace/members")).status_code == 403


async def test_remove_member_revokes_sessions(make_account, login):
    admin = await make_account("admin@example.com", Role.ADMIN)
    res = await make_account("res@example.com", Role.RESEARCHER, workspace_id=admin.workspace_id)
    c = await login(admin)
    res_client = await login(res)
    assert (await res_client.get("/auth/me")).status_code == 200

    assert (await c.delete(f"/workspace/members/{res.user_id}")).status_code == 204
    assert (await res_client.get("/auth/me")).status_code == 401
    assert res.email not in {m["email"] for m in (await c.get("/workspace/members")).json()}
    # Повторно убрать нельзя: участника уже нет
    assert (await c.delete(f"/workspace/members/{res.user_id}")).status_code == 404


async def test_cannot_remove_self_or_last_admin(make_account, login):
    admin = await make_account("admin@example.com", Role.ADMIN)
    c = await login(admin)
    r = await c.delete(f"/workspace/members/{admin.user_id}")
    assert r.status_code == 409 and r.json()["code"] == "last_admin"

    other = await make_account("admin2@example.com", Role.ADMIN, workspace_id=admin.workspace_id)
    r = await c.delete(f"/workspace/members/{admin.user_id}")
    assert r.status_code == 409 and r.json()["code"] == "cannot_remove_self"
    assert (await c.delete(f"/workspace/members/{other.user_id}")).status_code == 204
