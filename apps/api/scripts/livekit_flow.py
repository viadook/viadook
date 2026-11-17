"""Проверка основного сценария на настоящем LiveKit без браузера (синтетические потоки через rtc-SDK).

Запуск (нужны `make dev`-инфраструктура, миграции, сид и работающий API на :8000):
    uv run python scripts/livekit_flow.py

Что делает: входит исследователем, открывает комнату, заходит респондентом по ссылке, публикует камеру, микрофон и экран,
стартует интервью, останавливает показ экрана (ждёт паузу), возвращает (ждёт продолжение), завершает и проверяет,
что файлы дорожек записаны, а manifest.json и marks.csv скачиваются.
"""

import asyncio
import math
import os
import struct
import sys
import time

import httpx
from livekit import rtc

API = os.environ.get("API_URL", "http://localhost:8000/api/v1")
EMAIL, PASSWORD = "researcher@demo.local", "demo-password-1"


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Publisher:
    """Публикует синтетические источники и умеет снимать/возвращать любой из них."""

    def __init__(self, url: str, token: str) -> None:
        self.url, self.token = url, token
        self.room = rtc.Room()
        self.pubs: dict[str, rtc.LocalTrackPublication] = {}
        self.sources: dict[str, object] = {}
        self._tasks: list[asyncio.Task] = []

    async def connect(self) -> None:
        await self.room.connect(self.url, self.token)

    async def publish(self, name: str) -> None:
        lp = self.room.local_participant
        if name == "microphone":
            src = rtc.AudioSource(48000, 1)
            track = rtc.LocalAudioTrack.create_audio_track("mic", src)
            opts = rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
            self._tasks.append(asyncio.create_task(self._feed_audio(src)))
        else:
            src = rtc.VideoSource(640, 360)
            track = rtc.LocalVideoTrack.create_video_track(name, src)
            source = rtc.TrackSource.SOURCE_CAMERA if name == "camera" else rtc.TrackSource.SOURCE_SCREENSHARE
            opts = rtc.TrackPublishOptions(source=source, simulcast=False)
            self._tasks.append(asyncio.create_task(self._feed_video(src)))
        self.pubs[name] = await lp.publish_track(track, opts)
        self.sources[name] = src

    async def unpublish(self, name: str) -> None:
        await self.room.local_participant.unpublish_track(self.pubs.pop(name).sid)

    async def _feed_video(self, src: rtc.VideoSource) -> None:
        n = 0
        while True:
            color = bytes([(n * 5) % 255, 90, 160, 255])
            src.capture_frame(rtc.VideoFrame(640, 360, rtc.VideoBufferType.RGBA, color * (640 * 360)))
            n += 1
            await asyncio.sleep(1 / 15)

    async def _feed_audio(self, src: rtc.AudioSource) -> None:
        t = 0
        while True:
            pcm = struct.pack(
                "<480h", *[int(6000 * math.sin(2 * math.pi * 440 * (t * 480 + i) / 48000)) for i in range(480)]
            )
            await src.capture_frame(rtc.AudioFrame(pcm, 48000, 1, 480))
            t += 1

    async def close(self) -> None:
        for t in self._tasks:
            t.cancel()
        await self.room.disconnect()


async def wait_for(client: httpx.AsyncClient, url: str, predicate, what: str, timeout: float = 25) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        data = (await client.get(url)).json()
        if predicate(data):
            log(f"ok: {what}")
            return data
        await asyncio.sleep(0.7)
    raise SystemExit(f"FAIL: не дождались — {what}; последнее состояние: {data}")


async def main() -> None:
    async with (
        httpx.AsyncClient(base_url=API, timeout=30) as researcher,
        httpx.AsyncClient(base_url=API, timeout=30) as resp,
    ):
        r = await researcher.post("/auth/login", json={"email": EMAIL, "password": PASSWORD})
        r.raise_for_status()
        researcher.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        projects = (await researcher.get("/projects")).json()["items"]
        if not projects:
            raise SystemExit("Нет проектов: запустите `uv run python -m app.seed`")
        created = await researcher.post(
            "/interviews",
            json={"project_id": projects[0]["id"], "title": "Проверка LiveKit", "device_profile_key": "computer"},
        )
        created.raise_for_status()
        iid = created.json()["id"]
        log(f"интервью {iid}")
        link = (await researcher.post(f"/interviews/{iid}/respondent-link")).json()
        link_token = link["token"]
        (await researcher.post(f"/interviews/{iid}/open")).raise_for_status()

        sess = await resp.post(
            f"/respondent/links/{link_token}/sessions",
            json={"device": "computer", "consent": True, "consent_version": "2026-10-v1"},
        )
        sess.raise_for_status()
        resp.headers["Authorization"] = f"Bearer {sess.json()['token']}"
        rtok = (await resp.post("/respondent/room-token")).json()
        itok = (await researcher.post(f"/interviews/{iid}/room-token")).json()

        interviewer, respondent = Publisher(itok["url"], itok["token"]), Publisher(rtok["url"], rtok["token"])
        await interviewer.connect()
        await respondent.connect()
        for name in ("camera", "microphone"):
            await interviewer.publish(name)
        for name in ("camera", "microphone", "screen"):
            await respondent.publish(name)
        try:
            state_url = f"/interviews/{iid}/state"
            await wait_for(
                researcher,
                state_url,
                lambda s: all(x["state"] == "live" for x in s["sources"]),
                "все источники респондента live",
            )
            start = await researcher.post(f"/interviews/{iid}/start")
            assert start.status_code == 200, start.text
            log("интервью идёт")
            stages = (await researcher.get(f"/interviews/{iid}")).json()["stages"]

            async def start_stage(index: int) -> None:
                # Подэтап (если есть) запускает свою группу сам; новая группа закрывает прежнюю
                if index >= len(stages):
                    return
                stage = stages[index]
                leaf = (stage["children"] or [stage])[0]
                r = await researcher.post(f"/interviews/{iid}/marks", json={"kind": "interval", "stage_id": leaf["id"]})
                assert r.status_code == 201, r.text

            await start_stage(0)
            m = await researcher.post(f"/interviews/{iid}/marks", json={"kind": "point", "label": "Метка из скрипта"})
            assert m.status_code == 201, m.text
            c = await researcher.post(
                f"/interviews/{iid}/marks", json={"kind": "point", "comment": "Респондент сразу нашёл главную кнопку"}
            )
            assert c.status_code == 201, c.text
            await asyncio.sleep(6)

            await respondent.unpublish("screen")
            s = await wait_for(researcher, state_url, lambda s: s["status"] == "paused", "пауза после остановки экрана")
            assert s["pause"]["lost"][0]["source"] == "screen", s["pause"]
            rs = (await resp.get("/respondent/state")).json()
            assert rs["status"] == "paused", rs
            await asyncio.sleep(3)
            await respondent.publish("screen")
            await wait_for(
                researcher, state_url, lambda s: s["status"] == "running", "продолжение после возврата экрана"
            )
            await start_stage(1)
            await researcher.post(
                f"/interviews/{iid}/marks", json={"kind": "point", "comment": "Сомневался перед оплатой"}
            )
            await asyncio.sleep(5)

            fin = await researcher.post(f"/interviews/{iid}/finish")
            assert fin.status_code == 200, fin.text
            log("интервью завершено, ждём файлы от Egress")
            res = await wait_for(
                researcher,
                f"/interviews/{iid}/results",
                lambda r: (
                    len(r["files"]) >= 6
                    and all(f["status"] != "recording" for f in r["files"])
                    and r["track_file_count"] >= 6
                ),
                "файлы дорожек записаны (3 респондента + камера/микрофон интервьюера + 2-й сегмент экрана)",
                timeout=40,
            )
            for f in res["files"]:
                log(f"  {f['file_name']:45} {f['duration_ms']} мс  {f['size_bytes']} Б  {f['status']}")
            first = res["files"][0]
            part = await researcher.get(
                f"/interviews/{iid}/files/{first['id']}", headers={"Range": "bytes=0-99"}, follow_redirects=True
            )
            assert part.status_code == 206 and len(part.content) == 100, part.status_code
            man = (await researcher.get(f"/interviews/{iid}/manifest.json")).json()
            assert len(man["tracks"]) == res["track_file_count"] and man["pauses"], man["pauses"]
            csv = await researcher.get(f"/interviews/{iid}/marks.csv")
            assert "Метка из скрипта" in csv.text
            log(f"manifest: дорожек {len(man['tracks'])}, пауз {len(man['pauses'])}, событий {len(man['events'])}")
            log("УСПЕХ")
        finally:
            await interviewer.close()
            await respondent.close()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
