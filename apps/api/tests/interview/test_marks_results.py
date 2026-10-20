"""Метки, результаты, manifest.json, marks.csv, выдача файлов с Range, права и изоляция по комнате/результатам."""

import json

import pytest

from app.models.enums import Role
from app.schemas.manifest import Manifest
from tests.factories import grant_client
from tests.interview.test_flow import open_and_connect, publish_all, state


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


async def running_interview(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    publish_all(media, rt["room"], rt["identity"])
    assert (await client.post(f"/interviews/{seeded.interview_id}/start")).status_code == 200
    return account, client, seeded, rclient, auth, rt


async def test_marks_rules(lead, anon, seed_interview, media, make_account, login):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    base = f"/interviews/{seeded.interview_id}/marks"
    # до старта метки ставить нельзя (BR-25)
    early = await client.post(base, json={"kind": "point", "label": "x"})
    assert early.status_code == 409 and early.json()["code"] == "invalid_state"
    publish_all(media, rt["room"], rt["identity"])
    await client.post(f"/interviews/{seeded.interview_id}/start")
    base = f"/interviews/{seeded.interview_id}/marks"

    interval = await client.post(
        base, json={"kind": "interval", "stage_id": str(seeded.stage_ids[1]), "comment": "начало"}
    )
    assert interval.status_code == 201 and interval.json()["ended_at"] is None
    point = await client.post(base, json={"kind": "point", "label": "Нажал «Купить»", "comment": "сомневался"})
    # комментарий привязывается к идущему этапу (BR-23)
    assert point.status_code == 201 and point.json()["stage_id"] == str(seeded.stage_ids[1])
    assert (await client.post(base, json={"kind": "point"})).status_code == 201  # есть идущий этап — название не нужно
    assert (
        await client.post(base, json={"kind": "point", "stage_id": "00000000-0000-0000-0000-000000000001"})
    ).status_code == 404

    ended = await client.post(f"/marks/{interval.json()['id']}/end")
    assert ended.status_code == 200 and ended.json()["ended_at"] is not None
    assert (await client.post(f"/marks/{point.json()['id']}/end")).json()["code"] == "invalid_state"

    other_account = await make_account("other@example.com", workspace_id=account.workspace_id)
    await grant_client(other_account, seeded.client_id)
    other = await login(other_account)
    assert (await other.post(base, json={"kind": "point", "label": "x"})).json()["code"] == "not_lead"
    assert (await other.patch(f"/marks/{point.json()['id']}", json={"comment": "x"})).json()["code"] == "not_lead"

    await client.post(f"/interviews/{seeded.interview_id}/finish")
    patched = await client.patch(
        f"/marks/{point.json()['id']}", json={"comment": "исправлено"}
    )  # BR-25: после завершения можно
    assert patched.status_code == 200 and patched.json()["comment"] == "исправлено"
    assert len(await state(client, seeded.interview_id)) > 0
    assert len((await client.get(base)).json()) == 4  # группа, подэтап, комментарий, ещё одна точка


async def test_results_manifest_and_csv(lead, anon, seed_interview, media, storage_dir):
    account, client, seeded, rclient, auth, rt = await running_interview(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    await client.post(
        f"/interviews/{seeded.interview_id}/marks",
        json={"kind": "interval", "stage_id": str(seeded.stage_ids[1]), "comment": "а, б"},
    )
    await client.post(f"/interviews/{seeded.interview_id}/finish")

    # Egress сообщает итоги: файлы, длительность, размер (вебхук egress_ended)
    results = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()
    assert len(results["files"]) == 3 and results["track_file_count"] == 0  # пока нет данных от Egress
    for f in results["files"]:
        key = f"interviews/{seeded.interview_id}/respondent-computer-{f['source']}-1"
        path = storage_dir / (key + ".webm")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"0123456789" * 100)
        egress_id = next(e.egress_id for e in media.egresses if e.filepath.endswith(key))
        body = {
            "event": "egress_ended",
            "egress_id": egress_id,
            "egress_ok": True,
            "file": {
                "filename": f"/out/{key}.webm",
                "started_at": "2026-10-20T10:00:00+00:00",
                "ended_at": "2026-10-20T10:00:05+00:00",
                "duration_ms": 5000,
                "size_bytes": 1000,
            },
        }
        hook = await anon().post("/webhooks/livekit", json=body, headers={"authorization": "fake-signature"})
        assert hook.status_code == 204

    results = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()
    assert results["track_file_count"] == 3 and results["total_download_count"] == 5  # + manifest.json + marks.csv
    assert results["total_size_bytes"] == 3000
    assert {f["file_name"] for f in results["files"]} == {
        "respondent-computer-camera-1.webm",
        "respondent-computer-microphone-1.webm",
        "respondent-computer-screen-1.webm",
    }

    manifest = json.loads((await client.get(f"/interviews/{seeded.interview_id}/manifest.json")).text)
    assert manifest["schema_version"] == 2 and manifest["sync"]["method"] == "server_clock"
    assert len(manifest["tracks"]) == 3 and manifest["tracks"][0]["duration_ms"] == 5000
    assert manifest["interview"]["status"] == "finished" and {m["stage"] for m in manifest["marks"]} == {
        "Задача 1",
        "Задача 1 / Шаг 1",
    }
    assert manifest["events"][0]["type"] == "interview_opened"

    # Контракт для конвейеров анализа: строгая схема, этапы, единая хронология по offset_ms
    Manifest.model_validate(manifest)
    assert [st["path"] for st in manifest["stages"]][:2] == [["Задача 1"], ["Задача 1", "Шаг 1"]]
    assert {tuple(i["path"]) for i in manifest["stage_timeline"]} == {("Задача 1",), ("Задача 1", "Шаг 1")}
    offsets = [item["at_ms"] for item in manifest["timeline"]]
    assert offsets == sorted(offsets) and {"track_start", "stage_start", "stage_end"} <= {
        item["type"] for item in manifest["timeline"]
    }
    assert manifest["respondents"] and manifest["analysis"]["status"] == "not_run"

    csv_resp = await client.get(f"/interviews/{seeded.interview_id}/marks.csv")
    assert csv_resp.headers["content-type"].startswith("text/csv")
    assert (
        csv_resp.content.startswith(b"\xef\xbb\xbf")
        and "Задача 1 / Шаг 1" in csv_resp.text
        and '"а, б"' in csv_resp.text
    )

    # «Скачать всё» одним ZIP: 3 файла дорожек + manifest.json + marks.csv
    archive = await client.get(f"/interviews/{seeded.interview_id}/archive.zip")
    assert archive.status_code == 200 and archive.headers["content-type"] == "application/zip"
    import io
    import zipfile

    names = zipfile.ZipFile(io.BytesIO(archive.content)).namelist()
    assert len(names) == 5 and "manifest.json" in names and "marks.csv" in names

    # скачивание и перемотка (Range)
    file_id = results["files"][0]["id"]
    full = await client.get(f"/interviews/{seeded.interview_id}/files/{file_id}", params={"download": "true"})
    assert full.status_code == 200 and len(full.content) == 1000 and "attachment" in full.headers["content-disposition"]
    part = await client.get(f"/interviews/{seeded.interview_id}/files/{file_id}", headers={"Range": "bytes=10-19"})
    assert (
        part.status_code == 206
        and part.content == b"0123456789"
        and part.headers["content-range"] == "bytes 10-19/1000"
    )
    assert part.headers["accept-ranges"] == "bytes"


async def test_isolation_between_workspaces(lead, anon, seed_interview, media, make_account, login):
    account, client, seeded, rclient, auth, rt = await running_interview(lead, anon, seed_interview, media)
    stranger = await login(await make_account("x@other.com", ws_name="Other"))
    i = seeded.interview_id
    await client.post(f"/interviews/{i}/marks", json={"kind": "point", "label": "m"})
    mark_id = (await client.get(f"/interviews/{i}/marks")).json()[0]["id"]
    results = (await client.get(f"/interviews/{i}/results")).json()
    seg_id = results["files"][0]["id"]
    calls = [
        stranger.post(f"/interviews/{i}/open"),
        stranger.post(f"/interviews/{i}/room-token"),
        stranger.post(f"/interviews/{i}/start"),
        stranger.post(f"/interviews/{i}/finish"),
        stranger.get(f"/interviews/{i}/state"),
        stranger.get(f"/interviews/{i}/marks"),
        stranger.post(f"/interviews/{i}/marks", json={"kind": "point", "label": "x"}),
        stranger.post(f"/marks/{mark_id}/end"),
        stranger.patch(f"/marks/{mark_id}", json={"comment": "x"}),
        stranger.get(f"/interviews/{i}/results"),
        stranger.get(f"/interviews/{i}/files/{seg_id}"),
        stranger.get(f"/interviews/{i}/manifest.json"),
        stranger.get(f"/interviews/{i}/marks.csv"),
    ]
    for call in calls:
        r = await call
        assert r.status_code == 404, (r.request.url, r.status_code, r.text)


async def test_unauthenticated_and_respondent_boundaries(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await running_interview(lead, anon, seed_interview, media)
    i = seeded.interview_id
    for method, url in [
        ("get", f"/interviews/{i}/state"),
        ("post", f"/interviews/{i}/start"),
        ("get", f"/interviews/{i}/results"),
    ]:
        assert (await getattr(anon(), method)(url)).status_code == 401
    assert (await anon().get("/respondent/state")).status_code == 401
    assert (await anon().get("/respondent/state", headers={"Authorization": "Bearer nope"})).status_code == 401
    # токен респондента не даёт доступа к API исследователя
    assert (await rclient.get(f"/interviews/{i}/state", headers=auth)).status_code == 401
    # без CSRF-заголовка изменение отклоняется
    client.headers.pop("X-CSRF-Token")
    assert (await client.post(f"/interviews/{i}/finish")).json()["code"] == "csrf_invalid"


async def test_events_cursor_is_contiguous(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await running_interview(lead, anon, seed_interview, media)
    s = await state(client, seeded.interview_id)
    seqs = [e["seq"] for e in s["events"]]
    assert seqs == list(range(1, len(seqs) + 1)) and s["last_seq"] == seqs[-1]
    again = await state(client, seeded.interview_id, after=s["last_seq"])
    assert again["events"] == []
    assert s["status"] == "running"


async def stage_marks(client, interview_id):
    marks = (await client.get(f"/interviews/{interview_id}/marks")).json()
    return {m["stage_id"]: m for m in marks if m["kind"] == "interval"}


async def test_stage_timer_rules(lead, anon, seed_interview, media):
    _, client, seeded, _, _, _ = await running_interview(lead, anon, seed_interview, media)
    group1, sub1, group2, sub2 = seeded.stage_ids
    base = f"/interviews/{seeded.interview_id}/marks"
    gid = lambda x: str(x)  # noqa: E731

    # комментарий без этапа и без названия: этапа ещё нет — нужно название
    assert (await client.post(base, json={"kind": "point"})).json()["code"] == "label_required"

    # подэтап запускает свою группу, оба идут параллельно
    assert (await client.post(base, json={"kind": "interval", "stage_id": gid(sub1)})).status_code == 201
    open_now = await stage_marks(client, seeded.interview_id)
    assert open_now[gid(group1)]["ended_at"] is None and open_now[gid(sub1)]["ended_at"] is None
    assert (await client.post(base, json={"kind": "interval", "stage_id": gid(sub1)})).json()[
        "code"
    ] == "stage_already_open"

    # комментарий уходит в самый глубокий идущий этап
    note = await client.post(base, json={"kind": "point", "comment": "заметка"})
    assert note.json()["stage_id"] == gid(sub1)

    # новая группа закрывает прежнюю группу и её подэтап
    assert (await client.post(base, json={"kind": "interval", "stage_id": gid(group2)})).status_code == 201
    after = await stage_marks(client, seeded.interview_id)
    assert after[gid(group1)]["ended_at"] is not None and after[gid(sub1)]["ended_at"] is not None
    assert after[gid(group2)]["ended_at"] is None

    # подэтап новой группы: группа уже идёт, второй раз не открывается
    await client.post(base, json={"kind": "interval", "stage_id": gid(sub2)})
    marks = (await client.get(base)).json()
    assert sum(1 for m in marks if m["stage_id"] == gid(group2) and m["kind"] == "interval") == 1

    # остановка группы останавливает подэтап
    group_mark = next(m for m in marks if m["stage_id"] == gid(group2))
    assert (await client.post(f"/marks/{group_mark['id']}/end")).status_code == 200
    final = await stage_marks(client, seeded.interview_id)
    assert final[gid(sub2)]["ended_at"] is not None


def test_manifest_json_schema_is_up_to_date():
    """Файл схемы в docs/ должен совпадать с моделью: правишь модель — пересобери `uv run python -m app.schemas.manifest`."""
    from app.schemas.manifest import MANIFEST_SCHEMA_PATH, schema_text

    assert MANIFEST_SCHEMA_PATH.read_text(encoding="utf-8") == schema_text()
