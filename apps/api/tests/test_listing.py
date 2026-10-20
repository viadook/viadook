"""Список интервью: несколько статусов, поиск, сводка для вкладок; счётчики в списках клиентов и проектов."""

from app.models.enums import InterviewStatus, Role
from tests.factories import mk_client, mk_interview, mk_project, set_status


async def _admin_client(make_account, login):
    account = await make_account("admin@example.com", Role.ADMIN)
    return account, await login(account)


async def test_multi_status_search_and_summary(make_account, login):
    account, c = await _admin_client(make_account, login)
    client = await mk_client(c, "Альфа-банк")
    project = await mk_project(c, client["id"], "Мобильное приложение")
    planned = await mk_interview(c, project["id"], "Первое интервью")
    running = await mk_interview(c, project["id"], "Второе интервью")
    finished = await mk_interview(c, project["id"], "Третье_интервью 100%")
    await set_status(running["id"], InterviewStatus.RUNNING, account.user_id)
    await set_status(finished["id"], InterviewStatus.FINISHED)

    active = (
        await c.get("/interviews", params=[("status", "waiting"), ("status", "running"), ("status", "paused")])
    ).json()
    assert [i["id"] for i in active["items"]] == [running["id"]]
    both = (await c.get("/interviews", params=[("status", "planned"), ("status", "finished")])).json()
    assert {i["id"] for i in both["items"]} == {planned["id"], finished["id"]}

    by_title = (await c.get("/interviews", params={"q": "второе"})).json()["items"]
    assert [i["id"] for i in by_title] == [running["id"]]
    by_client = (await c.get("/interviews", params={"q": "альфа"})).json()["items"]
    assert len(by_client) == 3
    by_project = (await c.get("/interviews", params={"q": "мобильное"})).json()["items"]
    assert len(by_project) == 3
    # спецсимволы LIKE ищутся буквально
    special = (await c.get("/interviews", params={"q": "100%"})).json()["items"]
    assert [i["id"] for i in special] == [finished["id"]]
    assert (await c.get("/interviews", params={"q": "нет такого"})).json()["items"] == []

    summary = (await c.get("/interviews/summary")).json()
    assert summary == {"active": 1, "planned": 1, "finished": 1}


async def test_summary_and_search_are_workspace_scoped(make_account, login):
    _, a = await _admin_client(make_account, login)
    other = await make_account("x@other.com", Role.ADMIN, ws_name="Other")
    b = await login(other)
    client = await mk_client(a, "Секретный клиент")
    project = await mk_project(a, client["id"])
    await mk_interview(a, project["id"], "Секретное интервью")
    assert (await b.get("/interviews/summary")).json() == {"active": 0, "planned": 0, "finished": 0}
    assert (await b.get("/interviews", params={"q": "секретн"})).json()["items"] == []


async def test_counts_in_lists(make_account, login):
    _, c = await _admin_client(make_account, login)
    client = await mk_client(c, "Клиент")
    p1 = await mk_project(c, client["id"], "П1")
    await mk_project(c, client["id"], "П2")
    await mk_interview(c, p1["id"], "И1")
    await mk_interview(c, p1["id"], "И2")
    clients = (await c.get("/clients")).json()["items"]
    assert clients[0]["projects_count"] == 2 and clients[0]["interviews_count"] == 2
    projects = {p["name"]: p for p in (await c.get("/projects")).json()["items"]}
    assert projects["П1"]["interviews_count"] == 2 and projects["П2"]["interviews_count"] == 0
    # вне списка счётчиков нет
    assert (await c.get(f"/clients/{client['id']}")).json()["projects_count"] is None
