from datetime import timedelta

from app.core.clock import set_clock, utcnow
from app.models.enums import Role
from tests.conftest import PASSWORD


async def test_login_me_logout(make_account, anon):
    acc = await make_account("a@example.com", Role.ADMIN)
    client = anon()
    r = await client.post("/auth/login", json={"email": "A@Example.com", "password": PASSWORD})
    assert r.status_code == 200
    body = r.json()
    assert body["role"] == "admin" and body["workspace"]["id"] == str(acc.workspace_id)
    assert "ux_session" in r.headers["set-cookie"] and "HttpOnly" in r.headers["set-cookie"]

    me = await client.get("/auth/me")
    assert me.status_code == 200 and me.json()["user"]["email"] == "a@example.com"

    out = await client.post("/auth/logout", headers={"X-CSRF-Token": body["csrf_token"]})
    assert out.status_code == 204
    assert (await client.get("/auth/me")).status_code == 401


async def test_wrong_password_is_problem_json(make_account, anon):
    await make_account("a@example.com")
    r = await anon().post("/auth/login", json={"email": "a@example.com", "password": "wrong-password"})
    assert r.status_code == 401
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["code"] == "invalid_credentials"


async def test_login_rate_limit(make_account, anon):
    await make_account("a@example.com")
    client = anon()
    for _ in range(5):
        assert (
            await client.post("/auth/login", json={"email": "a@example.com", "password": "bad-bad-bad"})
        ).status_code == 401
    r = await client.post("/auth/login", json={"email": "a@example.com", "password": PASSWORD})
    assert r.status_code == 429 and r.json()["code"] == "too_many_attempts"


async def test_unauthenticated_is_401(anon):
    r = await anon().get("/auth/me")
    assert r.status_code == 401 and r.json()["code"] == "unauthorized"


async def test_csrf_required_for_unsafe_methods(make_account, anon):
    await make_account("a@example.com")
    client = anon()
    await client.post("/auth/login", json={"email": "a@example.com", "password": PASSWORD})
    r = await client.post("/auth/logout")  # без заголовка CSRF
    assert r.status_code == 403 and r.json()["code"] == "csrf_invalid"


async def test_foreign_origin_rejected(make_account, login):
    client = await login(await make_account("a@example.com"))
    r = await client.post("/auth/logout", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["code"] == "csrf_origin"


async def test_session_expires(make_account, login):
    client = await login(await make_account("a@example.com"))
    future = utcnow() + timedelta(days=15)
    set_clock(lambda: future)
    assert (await client.get("/auth/me")).status_code == 401
