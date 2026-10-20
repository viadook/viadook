"""Жизненный цикл интервью: открытие, готовность источников, старт, пауза и продолжение, завершение, запись."""

import pytest

from app.models.enums import Role, Source
from app.services.interview_state import interviewer_identity
from app.workers.reconciler import reconcile_once
from tests.factories import grant_client

CONSENT = {"device": "computer", "consent": True, "consent_version": "2026-10-v1"}


async def join_respondent(anon, seeded, *, device_body=None, ua=None):
    client = anon()
    headers = {"user-agent": ua} if ua else {}
    r = await client.post(
        f"/respondent/links/{seeded.link_token}/sessions", json=device_body or CONSENT, headers=headers
    )
    assert r.status_code == 201, r.text
    token = r.json()["token"]
    auth = {"Authorization": f"Bearer {token}"}
    rt = await client.post("/respondent/room-token", headers=auth)
    return client, auth, rt


@pytest.fixture
async def lead(make_account, login):
    account = await make_account("lead@example.com", Role.RESEARCHER)
    return account, await login(account)


async def open_and_connect(lead, anon, seed_interview, media):
    account, client = lead
    seeded = await seed_interview(account)
    r = await client.post(f"/interviews/{seeded.interview_id}/open")
    assert r.status_code == 200 and r.json()["status"] == "waiting"
    rclient, auth, rt = await join_respondent(anon, seeded)
    assert rt.status_code == 200, rt.text
    return account, client, seeded, rclient, auth, rt.json()


def publish_all(media, room, identity):
    for s in (Source.CAMERA, Source.MICROPHONE, Source.SCREEN):
        media.publish(room, identity, s)


async def state(client, interview_id, after=0):
    r = await client.get(f"/interviews/{interview_id}/state", params={"after": after})
    assert r.status_code == 200, r.text
    return r.json()


async def test_open_sets_lead_and_is_exclusive(lead, make_account, login, seed_interview, media):
    account, client = lead
    seeded = await seed_interview(account)
    other_account = await make_account("other@example.com", workspace_id=account.workspace_id)
    await grant_client(other_account, seeded.client_id)
    other = await login(other_account)
    r = await client.post(f"/interviews/{seeded.interview_id}/open")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "waiting" and body["lead"]["name"] == "lead"
    assert (await client.post(f"/interviews/{seeded.interview_id}/open")).status_code == 200  # идемпотентно
    busy = await other.post(f"/interviews/{seeded.interview_id}/open")
    assert busy.status_code == 409 and busy.json()["code"] == "interview_in_progress"
    # не ведущий не получает токен комнаты и не может начать
    assert (await other.post(f"/interviews/{seeded.interview_id}/room-token")).json()["code"] == "not_lead"
    assert (await other.post(f"/interviews/{seeded.interview_id}/start")).json()["code"] == "not_lead"
    # наблюдатель (P1): другой исследователь входит только на просмотр, права на публикацию нет, состояние не меняется
    obs = await other.post(f"/interviews/{seeded.interview_id}/room-token", params={"observe": "true"})
    assert obs.status_code == 200 and obs.json()["identity"].startswith("o-")
    assert media.issued_tokens[-1]["role"] == "observer" and media.issued_tokens[-1]["sources"] == ()
    assert (
        await client.post(f"/interviews/{seeded.interview_id}/room-token", params={"observe": "true"})
    ).status_code == 409
    # но видит статус и ведущего (BR-10/11)
    assert (await state(other, seeded.interview_id))["lead"]["name"] == "lead"


async def test_respondent_session_rules(lead, anon, seed_interview):
    account, client = lead
    seeded = await seed_interview(account)
    c = anon()
    path = f"/respondent/links/{seeded.link_token}"
    info = await c.get(path)
    assert info.status_code == 200 and info.json()["devices"][0]["sources"] == ["camera", "microphone", "screen"]
    no_consent = await c.post(f"{path}/sessions", json={**CONSENT, "consent": False})
    assert no_consent.status_code == 422 and no_consent.json()["code"] == "consent_required"
    phone = await c.post(
        f"{path}/sessions", json=CONSENT, headers={"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17)"}
    )
    assert phone.status_code == 422 and phone.json()["code"] == "unsupported_device"
    first = (await c.post(f"{path}/sessions", json=CONSENT)).json()
    second = (await c.post(f"{path}/sessions", json=CONSENT)).json()
    old = await c.get("/respondent/state", headers={"Authorization": f"Bearer {first['token']}"})
    assert old.status_code == 401 and old.json()["code"] == "session_superseded"  # BR-22
    new = await c.get("/respondent/state", headers={"Authorization": f"Bearer {second['token']}"})
    assert new.status_code == 200
    assert (await c.get("/respondent/links/unknown-token")).json()["code"] == "link_invalid"
    # комната ещё не открыта
    assert (await c.post("/respondent/room-token", headers={"Authorization": f"Bearer {second['token']}"})).json()[
        "code"
    ] == "room_not_open"


async def test_cannot_start_until_all_sources_live(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    media.publish(room, identity, Source.CAMERA)
    media.publish(room, identity, Source.MICROPHONE)  # экран не включён
    r = await client.post(f"/interviews/{seeded.interview_id}/start")
    assert r.status_code == 409 and r.json()["code"] == "source_missing"
    assert [m["source"] for m in r.json()["missing"]] == ["screen"]
    assert (await state(client, seeded.interview_id))["status"] == "waiting"
    media.publish(room, identity, Source.SCREEN)
    ok = await client.post(f"/interviews/{seeded.interview_id}/start")
    assert ok.status_code == 200 and ok.json()["status"] == "running"
    assert ok.json()["started_at"] is not None


async def test_pause_and_resume_with_recording_segments(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    publish_all(media, room, identity)
    media.publish(room, interviewer_identity(account.user_id), Source.CAMERA)  # интервьюер тоже пишется (Вопрос 4)
    assert (await client.post(f"/interviews/{seeded.interview_id}/start")).status_code == 200
    assert len(media.active_egresses()) == 4  # 3 источника респондента + камера интервьюера
    cursor = (await state(client, seeded.interview_id))["last_seq"]

    # Респондент остановил показ экрана: одна сверка — ещё не пауза (гашение дребезга), две — пауза
    media.unpublish(room, identity, Source.SCREEN)
    await reconcile_once()
    assert (await state(client, seeded.interview_id))["status"] == "running"
    await reconcile_once()
    s = await state(client, seeded.interview_id, after=cursor)
    assert s["status"] == "paused"
    assert s["pause"]["lost"] == [{"device": "computer", "source": "screen", "state": "lost", "reason": "user_stopped"}]
    types = [e["type"] for e in s["events"]]
    assert types == ["source_lost", "interview_paused"]
    assert [e["seq"] for e in s["events"]] == sorted(e["seq"] for e in s["events"])
    # обе стороны видят паузу и что именно отключено; респондент не видит событий и меток (BR-21)
    rs = (await rclient.get("/respondent/state", headers=auth)).json()
    assert rs["status"] == "paused" and rs["pause"]["lost"][0]["source"] == "screen"
    assert "events" not in rs and "marks" not in rs
    # запись во время паузы идёт для остальных дорожек (BR-14), у экрана сегмент остановлен
    assert len(media.active_egresses()) == 3

    # Экран вернулся: интервью продолжается, у экрана новый сегмент
    media.publish(room, identity, Source.SCREEN)
    await reconcile_once()
    s = await state(client, seeded.interview_id)
    assert s["status"] == "running" and s["pause"] is None
    assert len(media.active_egresses()) == 4
    results = (await client.get(f"/interviews/{seeded.interview_id}/results")).json()
    screen = [f for f in results["files"] if f["source"] == "screen"]
    assert sorted(f["segment_no"] for f in screen) == [1, 2]
    assert len(results["pauses"]) == 1 and results["pauses"][0]["end"] is not None


async def test_mute_pauses_and_client_hint_sets_reason(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    publish_all(media, room, identity)
    await client.post(f"/interviews/{seeded.interview_id}/start")

    media.set_muted(room, identity, Source.MICROPHONE, True)
    await reconcile_once()
    await reconcile_once()
    s = await state(client, seeded.interview_id)
    assert s["status"] == "paused" and s["pause"]["lost"][0]["reason"] == "muted"
    media.set_muted(room, identity, Source.MICROPHONE, False)
    await reconcile_once()
    assert (await state(client, seeded.interview_id))["status"] == "running"

    # Подсказка клиента сразу даёт паузу и причину, но только если медиасервер подтверждает пропажу
    media.unpublish(room, identity, Source.CAMERA)
    r = await rclient.post(
        "/respondent/source-reports", json={"source": "camera", "reason": "device_error"}, headers=auth
    )
    assert r.status_code == 204
    s = await state(client, seeded.interview_id)
    assert s["status"] == "paused" and s["pause"]["lost"][0]["reason"] == "device_error"
    # ложное сообщение при живом источнике ничего не меняет
    media.publish(room, identity, Source.CAMERA)
    await reconcile_once()
    await rclient.post("/respondent/source-reports", json={"source": "screen", "reason": "user_stopped"}, headers=auth)
    assert (await state(client, seeded.interview_id))["status"] == "running"


async def test_disconnect_via_webhook_pauses_immediately(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    publish_all(media, room, identity)
    await client.post(f"/interviews/{seeded.interview_id}/start")
    media.leave(room, identity)
    bad = await anon().post("/webhooks/livekit", json={"event": "participant_left"}, headers={"authorization": "nope"})
    assert bad.status_code == 401 and bad.json()["code"] == "webhook_signature"
    hook = await anon().post(
        "/webhooks/livekit",
        json={"event": "participant_connection_aborted", "room": room, "identity": identity},
        headers={"authorization": "fake-signature"},
    )
    assert hook.status_code == 204
    s = await state(client, seeded.interview_id)
    assert s["status"] == "paused"
    assert {x["reason"] for x in s["pause"]["lost"]} == {"disconnected"}
    types = [e["type"] for e in s["events"]]
    assert "respondent_dropped" in types and "interview_paused" in types


async def test_finish_closes_everything(lead, anon, seed_interview, media):
    account, client, seeded, rclient, auth, rt = await open_and_connect(lead, anon, seed_interview, media)
    room, identity = rt["room"], rt["identity"]
    publish_all(media, room, identity)
    await client.post(f"/interviews/{seeded.interview_id}/start")
    mark = (
        await client.post(
            f"/interviews/{seeded.interview_id}/marks", json={"kind": "interval", "stage_id": str(seeded.stage_ids[0])}
        )
    ).json()
    r = await client.post(f"/interviews/{seeded.interview_id}/finish")
    assert r.status_code == 200 and r.json()["status"] == "finished"
    assert media.active_egresses() == []
    closed = next(m for m in r.json()["marks"] if m["id"] == mark["id"])
    assert closed["ended_at"] is not None  # BR-24
    # финал: токены больше не выдаются, ссылка сообщает о завершении
    assert (await client.post(f"/interviews/{seeded.interview_id}/room-token")).status_code == 409
    gone = await rclient.post("/respondent/room-token", headers=auth)
    assert gone.status_code == 410 and gone.json()["code"] == "interview_finished"
    assert (await client.post(f"/interviews/{seeded.interview_id}/finish")).status_code == 409
    assert (await rclient.get(f"/respondent/links/{seeded.link_token}")).json()["status"] == "finished"
    # повторная сверка завершённое интервью не трогает
    await reconcile_once()
    assert (await state(client, seeded.interview_id))["status"] == "finished"
