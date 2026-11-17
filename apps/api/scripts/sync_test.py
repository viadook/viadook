"""Тест синхронизации дорожек (RECORDING_AND_SYNC.md §8).

Проводит интервью на настоящем LiveKit: респондент публикует камеру, микрофон и экран, в которых каждые 10 с
одновременно «вспышка» (белый кадр 300 мс) и «бип» (1 кГц, 300 мс). Посередине экран на несколько секунд пропадает
(пауза, новый сегмент). После завершения скачивает файлы и manifest.json, находит вспышки и бипы в файлах (ffmpeg) и
считает, насколько дорожки расходятся, если совмещать их ТОЛЬКО по серверным часам (start_ms из манифеста).

Запуск (инфраструктура, миграции, сид и API на :8000 работают; нужен ffmpeg в PATH):
    uv run python scripts/sync_test.py --minutes 2
    uv run python scripts/sync_test.py --minutes 30      # полный тест из

Ограничение: вспышка и бип порождаются одним скриптом из двух потоков данных, поэтому собственная погрешность скрипта
(десятки мс) входит в результат; она одинакова во всех дорожках и не растёт со временем — рост (дрейф) виден отдельно.
"""

import argparse
import asyncio
import json
import math
import os
import statistics
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx
import numpy as np
from livekit import rtc

API = os.environ.get("API_URL", "http://localhost:8000/api/v1")
EMAIL, PASSWORD = "researcher@demo.local", "demo-password-1"
PERIOD = 10.0  # секунд между сигналами
SIGNAL = 0.3  # длительность вспышки и бипа (экран пишется с ~5 кадр/с, 100 мс можно пропустить)
FPS = 30


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Signals:
    """Общий график сигналов: время события k = t0 + k * PERIOD."""

    def __init__(self) -> None:
        self.t0 = time.monotonic() + 2.0  # первый сигнал через 2 с после старта
        self.wall0 = time.time() + 2.0

    def active(self, now: float) -> bool:
        dt = now - self.t0
        return dt >= 0 and (dt % PERIOD) < SIGNAL


class Publisher:
    def __init__(self, url: str, token: str, signals: Signals) -> None:
        self.url, self.token, self.signals = url, token, signals
        self.room = rtc.Room()
        self.pubs: dict[str, rtc.LocalTrackPublication] = {}
        self.tasks: dict[str, asyncio.Task] = {}

    async def connect(self) -> None:
        await self.room.connect(self.url, self.token)

    async def publish(self, name: str) -> None:
        lp = self.room.local_participant
        if name == "microphone":
            src = rtc.AudioSource(48000, 1)
            track = rtc.LocalAudioTrack.create_audio_track("mic", src)
            opts = rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE)
            self.tasks[name] = asyncio.create_task(self._feed_audio(src))
        else:
            src = rtc.VideoSource(640, 360)
            track = rtc.LocalVideoTrack.create_video_track(name, src)
            source = rtc.TrackSource.SOURCE_CAMERA if name == "camera" else rtc.TrackSource.SOURCE_SCREENSHARE
            opts = rtc.TrackPublishOptions(source=source, simulcast=False)
            self.tasks[name] = asyncio.create_task(self._feed_video(src))
        self.pubs[name] = await lp.publish_track(track, opts)

    async def unpublish(self, name: str) -> None:
        self.tasks.pop(name).cancel()
        await self.room.local_participant.unpublish_track(self.pubs.pop(name).sid)

    async def _feed_video(self, src: rtc.VideoSource) -> None:
        dark, white = bytes([20, 20, 20, 255]) * (640 * 360), bytes([255, 255, 255, 255]) * (640 * 360)
        frame_no, start = 0, time.monotonic()
        while True:
            now = time.monotonic()
            src.capture_frame(
                rtc.VideoFrame(640, 360, rtc.VideoBufferType.RGBA, white if self.signals.active(now) else dark)
            )
            frame_no += 1
            await asyncio.sleep(max(0.0, start + frame_no / FPS - time.monotonic()))

    async def _feed_audio(self, src: rtc.AudioSource) -> None:
        # Пишем строго по расписанию часов: блок 10 мс, бип — на блоках, попадающих в окно сигнала
        block, start, n = 480, time.monotonic(), 0
        while True:
            t = start + n * block / 48000
            if self.signals.active(t):
                pcm = struct.pack(
                    f"<{block}h", *[int(12000 * math.sin(2 * math.pi * 1000 * i / 48000)) for i in range(block)]
                )
            else:
                pcm = b"\x00\x00" * block
            await src.capture_frame(rtc.AudioFrame(pcm, 48000, 1, block))
            n += 1

    async def close(self) -> None:
        for t in self.tasks.values():
            t.cancel()
        await self.room.disconnect()


async def wait_state(client: httpx.AsyncClient, url: str, predicate, what: str, timeout: float = 30) -> dict:
    end = time.time() + timeout
    while time.time() < end:
        data = (await client.get(url)).json()
        if predicate(data):
            return data
        await asyncio.sleep(0.7)
    raise SystemExit(f"FAIL: {what}")


def video_flashes(path: Path) -> list[float]:
    """Времена (с от начала файла) первых кадров каждой вспышки."""
    out = subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-vf",
            "signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
            "-an",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    times, level, t = [], [], None
    for line in out.splitlines():
        if "pts_time:" in line:
            t = float(line.split("pts_time:")[1].split()[0])
        elif "YAVG=" in line and t is not None:
            level.append((t, float(line.split("YAVG=")[1])))
    prev_bright = False
    for t, y in level:
        bright = y > 128
        if bright and not prev_bright:
            times.append(t)
        prev_bright = bright
    return times


def audio_beeps(path: Path) -> list[float]:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", "48000", "-"],
        capture_output=True,
        check=True,
    ).stdout
    x = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    win = 240  # 5 мс
    env = np.abs(x[: len(x) // win * win]).reshape(-1, win).max(axis=1)
    loud = env > 3000
    onsets = np.flatnonzero(loud[1:] & ~loud[:-1]) + 1
    times = [float(i * win / 48000) for i in onsets]
    # склеиваем соседние срабатывания внутри одного бипа
    merged: list[float] = []
    for t in times:
        if not merged or t - merged[-1] > 1.0:
            merged.append(t)
    return merged


async def main(minutes: float) -> None:
    signals = Signals()
    async with (
        httpx.AsyncClient(base_url=API, timeout=60) as researcher,
        httpx.AsyncClient(base_url=API, timeout=60) as resp,
    ):
        r = await researcher.post("/auth/login", json={"email": EMAIL, "password": PASSWORD})
        r.raise_for_status()
        researcher.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        project = (await researcher.get("/projects")).json()["items"][0]["id"]
        iid = (
            await researcher.post(
                "/interviews",
                json={
                    "project_id": project,
                    "title": f"Тест синхронизации {minutes} мин",
                    "device_profile_key": "computer",
                },
            )
        ).json()["id"]
        link = (await researcher.post(f"/interviews/{iid}/respondent-link")).json()["token"]
        (await researcher.post(f"/interviews/{iid}/open")).raise_for_status()
        sess = (
            await resp.post(
                f"/respondent/links/{link}/sessions",
                json={"device": "computer", "consent": True, "consent_version": "2026-10-v1"},
            )
        ).json()
        resp.headers["Authorization"] = f"Bearer {sess['token']}"
        rt = (await resp.post("/respondent/room-token")).json()
        pub = Publisher(rt["url"], rt["token"], signals)
        await pub.connect()
        for name in ("camera", "microphone", "screen"):
            await pub.publish(name)
        state_url = f"/interviews/{iid}/state"
        await wait_state(
            researcher, state_url, lambda s: all(x["state"] == "live" for x in s["sources"]), "источники не стали live"
        )
        (await researcher.post(f"/interviews/{iid}/start")).raise_for_status()
        log(f"интервью {iid} идёт, длительность {minutes} мин")
        total = minutes * 60
        await asyncio.sleep(total / 2)
        log("обрыв: экран пропадает на 6 с")
        await pub.unpublish("screen")
        await wait_state(researcher, state_url, lambda s: s["status"] == "paused", "нет паузы")
        await asyncio.sleep(6)
        await pub.publish("screen")
        await wait_state(researcher, state_url, lambda s: s["status"] == "running", "нет продолжения")
        await asyncio.sleep(total / 2 - 8)
        (await researcher.post(f"/interviews/{iid}/finish")).raise_for_status()
        await pub.close()
        res = await wait_state(
            researcher,
            f"/interviews/{iid}/results",
            lambda r: r["track_file_count"] >= 4 and all(f["status"] != "recording" for f in r["files"]),
            "файлы не готовы",
            timeout=90,
        )
        manifest = (await researcher.get(f"/interviews/{iid}/manifest.json")).json()
        tmp = Path(tempfile.mkdtemp(prefix="sync_"))
        report = []
        for tr in manifest["tracks"]:
            if tr["role"] != "respondent":
                continue
            fid = next(f["id"] for f in res["files"] if f["file_name"] == tr["file"])
            path = tmp / tr["file"]
            path.write_bytes(
                (
                    await researcher.get(
                        f"/interviews/{iid}/files/{fid}", params={"download": "true"}, follow_redirects=True
                    )
                ).content
            )
            events = audio_beeps(path) if tr["kind"] == "audio" else video_flashes(path)
            report.append((tr, events))
            log(f"{tr['file']}: {len(events)} сигналов, start_ms={tr['start_ms']}, длительность {tr['duration_ms']} мс")

    # Выравниваем по серверным часам: абсолютное время сигнала = start_ms + время в файле.
    # Номер сигнала k определяем по номинальной сетке (период 10 с), эталон — медиана по всем дорожкам.
    rows: dict[int, dict[str, float]] = {}
    for tr, events in report:
        for t in events:
            absolute = tr["start_ms"] + t * 1000
            k = round((absolute - signals.wall0 * 1000) / (PERIOD * 1000) - 0.1)
            rows.setdefault(k, {})[f"{tr['source']}#{tr['segment_no']}"] = absolute
    log("\nСигнал k : расхождение относительно микрофона, мс (камера / экран)")
    diffs: dict[str, list[tuple[int, float]]] = {}
    for k in sorted(rows):
        r = rows[k]
        mic = r.get("microphone#1")
        if mic is None:
            continue
        line = []
        for key, val in r.items():
            if key != "microphone#1":
                d = val - mic
                diffs.setdefault(key, []).append((k, d))
                line.append(f"{key}: {d:+.0f}")
        log(f"  k={k:3d}  " + "   ".join(line))
    log("\nОтносительно расписания сигналов (часы этой машины = часы сервера), мс:")
    truth: dict[str, list[tuple[int, float]]] = {}
    for k in sorted(rows):
        for key, val in rows[k].items():
            truth.setdefault(key, []).append((k, val - (signals.wall0 * 1000 + k * PERIOD * 1000)))
    for key, vals in truth.items():
        xs = np.array([k * PERIOD for k, _ in vals])
        ys = np.array([v for _, v in vals])
        slope = float(np.polyfit(xs, ys, 1)[0]) * 60 if len(vals) > 2 else 0.0
        log(f"  {key}: первое {ys[0]:+.0f}, последнее {ys[-1]:+.0f}, наклон {slope:+.1f} мс/мин")
    log("\nИтог (мс, относительно микрофона):")
    summary = {}
    for key, vals in diffs.items():
        ds = [d for _, d in vals]
        slope = 0.0
        if len(vals) > 2:
            xs = np.array([k * PERIOD for k, _ in vals])
            slope = float(np.polyfit(xs, np.array(ds), 1)[0]) * 60  # мс за минуту
        summary[key] = {
            "n": len(ds),
            "mean_ms": round(statistics.mean(ds), 1),
            "max_abs_ms": round(max(abs(d) for d in ds), 1),
            "drift_ms_per_min": round(slope, 2),
        }
        log(f"  {key}: {summary[key]}")
    out = Path(__file__).resolve().parents[1] / "sync_test_result.json"
    out.write_text(
        json.dumps({"minutes": minutes, "interview_id": iid, "summary": summary}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    log(f"результат: {out}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--minutes", type=float, default=2.0)
    sys.exit(asyncio.run(main(ap.parse_args().minutes)))
