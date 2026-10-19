from app.models.enums import InterviewStatus, Role
from tests.factories import SCRIPT, mk_client, mk_interview, mk_project, set_status


async def _admin(make_account, login, email="admin@example.com"):
    return await login(await make_account(email, Role.ADMIN))


async def test_client_crud(make_account, login):
    c = await _admin(make_account, login)
    created = await mk_client(c, "  Acme  ")
    assert created["name"] == "Acme" and created["archived_at"] is None
    r = await c.patch(f"/clients/{created['id']}", json={"description": "Описание"})
    assert r.status_code == 200 and r.json()["description"] == "Описание" and r.json()["name"] == "Acme"
    r = await c.patch(f"/clients/{created['id']}", json={"name": "Acme 2"})
    assert r.json()["name"] == "Acme 2"
    assert (await c.get(f"/clients/{created['id']}")).json()["name"] == "Acme 2"
    assert (await c.post("/clients", json={"name": "   "})).status_code == 422


async def test_client_name_unique_among_active(make_account, login):
    c = await _admin(make_account, login)
    first = await mk_client(c, "Acme")
    r = await c.post("/clients", json={"name": "ACME"})
    assert r.status_code == 409 and r.json()["code"] == "name_taken"
    other = await mk_client(c, "Beta")
    r = await c.patch(f"/clients/{other['id']}", json={"name": "acme"})
    assert r.status_code == 409 and r.json()["code"] == "name_taken"
    # Название можно «занять» заново после архива
    assert (await c.post(f"/clients/{first['id']}/archive")).status_code == 200
    second = await mk_client(c, "Acme")
    # ...но вернуть из архива клиента с занятым названием нельзя
    r = await c.post(f"/clients/{first['id']}/unarchive")
    assert r.status_code == 409 and r.json()["code"] == "name_taken"
    assert second["id"] != first["id"]


async def test_other_workspace_can_reuse_name(make_account, login):
    a = await _admin(make_account, login, "a@example.com")
    b = await _admin(make_account, login, "b@example.com")
    await mk_client(a, "Acme")
    await mk_client(b, "Acme")


async def test_archive_and_include_archived(make_account, login):
    c = await _admin(make_account, login)
    keep = await mk_client(c, "Keep")
    gone = await mk_client(c, "Gone")
    r = await c.post(f"/clients/{gone['id']}/archive")
    assert r.status_code == 200 and r.json()["archived_at"] is not None
    assert [x["id"] for x in (await c.get("/clients")).json()["items"]] == [keep["id"]]
    both = (await c.get("/clients", params={"include_archived": True})).json()["items"]
    assert {x["id"] for x in both} == {keep["id"], gone["id"]}
    # Архивный клиент читается
    assert (await c.get(f"/clients/{gone['id']}")).status_code == 200
    r = await c.post(f"/clients/{gone['id']}/unarchive")
    assert r.status_code == 200 and r.json()["archived_at"] is None


async def test_cursor_pagination(make_account, login):
    c = await _admin(make_account, login)
    ids = [(await mk_client(c, f"C{i}"))["id"] for i in range(5)]
    seen: list[str] = []
    cursor = None
    pages = 0
    while True:
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        page = (await c.get("/clients", params=params)).json()
        seen += [x["id"] for x in page["items"]]
        pages += 1
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert pages == 3 and seen == list(reversed(ids))  # новые первыми, без повторов
    assert (await c.get("/clients", params={"cursor": "garbage"})).status_code == 422
    assert (await c.get("/clients", params={"limit": 0})).status_code == 422


async def test_project_crud_and_template_validation(make_account, login):
    c = await _admin(make_account, login)
    client = await mk_client(c)
    project = await mk_project(c, client["id"], "P1", SCRIPT)
    assert project["client_name"] == "Клиент"
    assert project["script_template"][0]["children"] == [{"title": "Знакомство"}, {"title": "Согласие"}]
    r = await c.patch(f"/projects/{project['id']}", json={"script_template": [{"title": "Один"}]})
    assert r.status_code == 200 and r.json()["script_template"] == [{"title": "Один", "children": []}]
    r = await c.patch(f"/projects/{project['id']}", json={"name": "P1b", "description": "d"})
    assert r.json()["name"] == "P1b" and len(r.json()["script_template"]) == 1

    def create(script):
        return c.post("/projects", json={"client_id": client["id"], "name": "V", "script_template": script})

    assert (await create([{"title": f"s{i}"} for i in range(51)])).status_code == 422
    assert (await create([{"title": "s", "children": [{"title": f"c{i}"} for i in range(51)]}])).status_code == 422
    assert (await create([{"title": ""}])).status_code == 422
    assert (await create([{"title": f"s{i}"} for i in range(50)])).status_code == 201
    assert (await c.post("/projects", json={"client_id": client["id"], "name": "V2"})).status_code == 201


async def test_project_name_unique_within_client(make_account, login):
    c = await _admin(make_account, login)
    c1, c2 = await mk_client(c, "C1"), await mk_client(c, "C2")
    await mk_project(c, c1["id"], "Same")
    r = await c.post("/projects", json={"client_id": c1["id"], "name": "same"})
    assert r.status_code == 409 and r.json()["code"] == "name_taken"
    await mk_project(c, c2["id"], "Same")


async def test_no_project_in_archived_client(make_account, login):
    c = await _admin(make_account, login)
    client = await mk_client(c)
    project = await mk_project(c, client["id"])
    await c.post(f"/clients/{client['id']}/archive")
    r = await c.post("/projects", json={"client_id": client["id"], "name": "New"})
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"
    # Проекты архивного клиента скрыты по умолчанию, но читаются
    assert (await c.get("/projects")).json()["items"] == []
    assert len((await c.get("/projects", params={"include_archived": True})).json()["items"]) == 1
    assert (await c.get(f"/projects/{project['id']}")).status_code == 200
    r = await c.post(f"/projects/{project['id']}/archive")
    assert r.status_code == 200
    r = await c.post(f"/projects/{project['id']}/unarchive")
    assert r.status_code == 409 and r.json()["code"] == "invalid_state"


async def test_project_filter_and_archive(make_account, login):
    c = await _admin(make_account, login)
    c1, c2 = await mk_client(c, "C1"), await mk_client(c, "C2")
    p1 = await mk_project(c, c1["id"], "P1")
    await mk_project(c, c2["id"], "P2")
    items = (await c.get("/projects", params={"client_id": c1["id"]})).json()["items"]
    assert [p["id"] for p in items] == [p1["id"]]
    assert (await c.post(f"/projects/{p1['id']}/archive")).json()["archived_at"] is not None
    assert (await c.get("/projects", params={"client_id": c1["id"]})).json()["items"] == []
    assert (await c.post(f"/projects/{p1['id']}/unarchive")).json()["archived_at"] is None


async def test_archive_blocked_by_active_interview(make_account, login):
    c = await _admin(make_account, login)
    client = await mk_client(c)
    project = await mk_project(c, client["id"])
    interview = await mk_interview(c, project["id"])
    for status in (InterviewStatus.WAITING, InterviewStatus.RUNNING, InterviewStatus.PAUSED):
        await set_status(interview["id"], status)
        for url in (f"/clients/{client['id']}/archive", f"/projects/{project['id']}/archive"):
            r = await c.post(url)
            assert r.status_code == 409 and r.json()["code"] == "interview_in_progress"
    await set_status(interview["id"], InterviewStatus.FINISHED)
    assert (await c.post(f"/projects/{project['id']}/archive")).status_code == 200
    assert (await c.post(f"/clients/{client['id']}/archive")).status_code == 200
