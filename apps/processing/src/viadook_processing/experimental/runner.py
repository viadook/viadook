"""Запуск анализа интервью: дорожки с диска → сигналы → отчёт.
Работает отдельным процессом; его запускает сервис обработки.

    python -m viadook_processing.experimental.runner job.json

Прогресс и итог пишутся в stdout строками JSON: {"event": "progress", ...}, {"event": "done", ...},
{"event": "error", ...}. Каждый модуль (звук, экран, лицо, расшифровка) изолирован: если он не может работать (нет
дорожки, библиотеки, модели) или упал, отчёт строится по остальным, а в `modules` записана причина.
"""

import hashlib
import json
import logging
import math
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
from viadook_contracts.analysis_report import (
    InsightReport,
    ModuleReason,
    ModuleStatus,
    Speaker,
    Transcript,
    TranscriptSegment,
)
from viadook_contracts.analysis_signals import ModelRef, SignalRecord

from viadook_processing import media_tools
from viadook_processing.experimental import audio, face, insights, optional, screen, transcribe

log = logging.getLogger(__name__)
RATE = media_tools.AUDIO_RATE
FRAMES_PER_SECOND = 1000 // audio.FRAME_MS

Emit = Callable[[dict[str, Any]], None]

_PATH = re.compile(r"(?:[A-Za-z]:)?[\\/][^'\"<>|\n]*[\\/]([^\\/'\"<>|\s]+)")


def error_detail(exc: BaseException, limit: int = 200) -> str:
    """Текст ошибки для отчёта: абсолютные пути сервера заменены именем файла, их видеть исследователю незачем."""
    return _PATH.sub(r"\1", f"{type(exc).__name__}: {exc}")[:limit]


class AnalysisError(Exception):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail


@dataclass
class JobSpec:
    manifest: dict[str, Any]
    paths: dict[str, str]  # id дорожки → путь к файлу
    out_dir: str
    ffmpeg: str = "ffmpeg"
    models_dir: str = "models"
    language: str | None = "ru"
    whisper_model: str = "small"
    vad: str = "auto"  # auto — Silero, если установлена; energy — только по громкости
    transcribe_interviewer: bool = True
    transcribe_enabled: bool = True
    face_enabled: bool = True
    consent: bool | None = None
    cpu_threads: int = 4
    manifest_sha256: str = ""

    @classmethod
    def load(cls, path: Path) -> "JobSpec":
        return cls(**json.loads(path.read_text(encoding="utf-8")))


def _manifest_tracks(spec: JobSpec, role: str, source: str) -> list[dict[str, Any]]:
    result = []
    for track in spec.manifest["tracks"]:
        if track["role"] != role or track["source"] != source or not track.get("primary", True):
            continue
        if track.get("offset_ms") is None or track["id"] not in spec.paths:
            continue
        result.append(track)
    return sorted(result, key=lambda t: t["offset_ms"])


def _duration_ms(manifest: dict[str, Any]) -> int:
    value = manifest["interview"].get("duration_ms")
    if value:
        return int(value)
    ends = [t.get("end_offset_ms") for t in manifest["tracks"] if t.get("end_offset_ms")]
    return int(max(ends)) if ends else 0


class _Progress:
    """Сводит доли отдельных этапов в общую долю работы."""

    def __init__(self, emit: Emit, plan: dict[str, float]) -> None:
        self.emit, self.plan, self.done = emit, plan, 0.0
        self._total = sum(plan.values()) or 1.0
        self._last = -1.0

    def phase(self, name: str) -> Callable[[float], None]:
        weight = self.plan.get(name, 0.0)
        base = self.done

        def update(fraction: float) -> None:
            value = (base + weight * min(1.0, max(0.0, fraction))) / self._total
            if value - self._last >= 0.005:
                self._last = value
                self.emit({"event": "progress", "phase": name, "fraction": round(value, 3)})

        return update

    def finish(self, name: str) -> None:
        self.done += self.plan.get(name, 0.0)
        self._last = max(self._last, self.done / self._total)
        self.emit({"event": "progress", "phase": name, "fraction": round(self._last, 3)})


def _write_jsonl(path: Path, records: list[SignalRecord]) -> None:
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        for record in records:
            handle.write(record.model_dump_json() + "\n")


def _place_seconds(target: np.ndarray, local: np.ndarray, offset_ms: int) -> None:
    """Кладёт посекундный ряд дорожки на общую шкалу со сдвигом, округлённым до секунды."""
    shift = round(offset_ms / 1000)
    n = min(len(local), len(target) - shift)
    if n > 0 and shift >= 0:
        chunk = target[shift : shift + n]
        incoming = local[:n]
        target[shift : shift + n] = np.where(np.isfinite(incoming), incoming, chunk)


def run_job(spec: JobSpec, emit: Emit) -> InsightReport:
    manifest = spec.manifest
    out = Path(spec.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    duration_ms = _duration_ms(manifest)
    if duration_ms <= 0:
        raise AnalysisError("no_duration")
    seconds = max(1, math.ceil(duration_ms / 1000))
    frames = seconds * FRAMES_PER_SECOND
    models_dir = Path(spec.models_dir)
    modules: list[ModuleStatus] = []
    models: list[ModelRef] = []
    records: dict[str, list[SignalRecord]] = {}
    ffmpeg = media_tools.ffmpeg_path(spec.ffmpeg)

    res_mic = _manifest_tracks(spec, "respondent", "microphone")
    int_mic = _manifest_tracks(spec, "interviewer", "microphone")
    res_screen = _manifest_tracks(spec, "respondent", "screen")
    res_cam = _manifest_tracks(spec, "respondent", "camera")
    whisper_dir = optional.whisper_model_dir(Path(models_dir), spec.whisper_model)
    transcribe_config = transcribe.TranscribeConfig(language=spec.language, cpu_threads=spec.cpu_threads)
    whisper = None
    if spec.transcribe_enabled and (res_mic or int_mic) and ffmpeg:
        whisper = transcribe.load_model(whisper_dir, transcribe_config)

    def count(tracks: list[dict[str, Any]]) -> float:
        return sum((t.get("duration_ms") or duration_ms) / 1000 for t in tracks)

    plan = {
        "audio": 0.02 * count(res_mic + int_mic),
        "screen": 0.05 * count(res_screen),
        "face": 0.15 * count(res_cam),
        "transcript": (0.20 * count(res_mic + (int_mic if spec.transcribe_interviewer else []))) if whisper else 0.0,
    }
    progress = _Progress(emit, {k: max(v, 1e-6) for k, v in plan.items() if v > 0} or {"audio": 1.0})

    # ---------- звук: речь, громкость, основной тон
    res_mask = np.zeros(frames, dtype=bool) if res_mic else None
    res_phonation_mask = np.zeros(frames, dtype=bool) if res_mic else None
    int_mask = np.zeros(frames, dtype=bool) if int_mic else None
    res_level = np.full(frames, -100.0, dtype=np.float32)  # громкость кадров на общей шкале (для разделения «утечки»)
    int_level = np.full(frames, -100.0, dtype=np.float32)
    rms_frames = np.full(frames, np.nan, dtype=np.float32)
    f0_frames = np.full(frames, np.nan, dtype=np.float32)
    res_alpha_ratio: np.ndarray | None = None
    vad_name = "energy"
    audio_used = False
    audio_failed: str | None = None
    mic_tracks = [(t, "respondent") for t in res_mic] + [(t, "interviewer") for t in int_mic]

    def decode(track: dict[str, Any]) -> np.ndarray | None:
        assert ffmpeg is not None
        return media_tools.decode_audio(ffmpeg, Path(spec.paths[track["id"]]))

    def place(target: np.ndarray, local: np.ndarray, offset_ms: int) -> None:
        start = round(offset_ms / audio.FRAME_MS)
        n = max(0, min(len(local), len(target) - start))
        if n > 0 and start >= 0:
            if target.dtype == bool:
                target[start : start + n] |= local[:n]
            else:
                target[start : start + n] = local[:n]

    if mic_tracks and ffmpeg:
        update = progress.phase("audio")
        try:
            for index, (track, role) in enumerate(mic_tracks):
                samples = decode(track)
                if samples is None:
                    continue
                rms = audio.frame_rms_db(samples, RATE)
                speech = transcribe.speech_timestamps(samples) if spec.vad == "auto" else None
                if speech is not None:
                    mask = audio.vad_mask_from_samples(speech, RATE, len(rms))
                    phon_mask = mask
                    vad_name = "silero"
                else:
                    mask = audio.energy_vad(rms)
                    # Отдельная «тонкая» маска фонации (close_gap_ms=80) сохраняет микропаузы 200–240 мс
                    phon_mask = audio.energy_vad(rms, close_gap_ms=80)
                place(res_mask if role == "respondent" else int_mask, mask, track["offset_ms"])  # type: ignore[arg-type]
                if role == "respondent" and res_phonation_mask is not None:
                    place(res_phonation_mask, phon_mask, track["offset_ms"])
                place(res_level if role == "respondent" else int_level, rms, track["offset_ms"])
                audio_used = True
                update((index + 1) / len(mic_tracks))
            if audio_used and res_mask is not None and int_mask is not None:
                res_mask, int_mask = (
                    audio.suppress_leak(res_mask, int_mask, res_level),
                    audio.suppress_leak(int_mask, res_mask, int_level),
                )
            if audio_used and res_mask is not None:
                alpha_sec = np.full(seconds, np.nan, dtype=np.float32)
                for track in res_mic:
                    samples = decode(track)
                    if samples is None:
                        continue
                    start = round(track["offset_ms"] / audio.FRAME_MS)
                    n = max(0, min(len(samples) // (RATE * audio.FRAME_MS // 1000) - 1, frames - start))
                    if n <= 0:
                        continue
                    local_mask = res_mask[start : start + n]
                    f0_hz = audio.f0_track(samples, RATE, local_mask)
                    f0_frames[start : start + n] = np.where(
                        np.isfinite(f0_hz[:n]), f0_hz[:n], f0_frames[start : start + n]
                    )
                    rms_frames[start : start + n] = np.where(local_mask, res_level[start : start + n], np.nan)
                    local_alpha = audio.alpha_ratio_per_second(
                        samples, RATE, local_mask, max(1, math.ceil(n / FRAMES_PER_SECOND))
                    )
                    _place_seconds(alpha_sec, local_alpha, track["offset_ms"])
                if np.isfinite(alpha_sec).any():
                    res_alpha_ratio = alpha_sec
        except Exception as exc:
            log.exception("audio analysis failed")
            audio_failed = error_detail(exc)
        progress.finish("audio")

    if audio_failed:
        modules.append(ModuleStatus(key="audio", state="failed", reason="error", detail=audio_failed))
        res_mask = int_mask = None
    elif audio_used:
        modules.append(ModuleStatus(key="audio", state="used", detail=vad_name))
        models.append(
            ModelRef(
                name=f"{vad_name}-vad+autocorrelation-f0",
                version="1",
                modality="voice",
                task="speech_activity,rms,f0",
                license="Silero VAD: MIT" if vad_name == "silero" else "код проекта",
                trained_on=None,
                calibrated=False,
            )
        )
    else:
        reason: ModuleReason = "no_ffmpeg" if mic_tracks and not ffmpeg else "no_track"
        modules.append(ModuleStatus(key="audio", state="skipped", reason=reason))
        res_mask = int_mask = None

    res_f0_st = res_rms = res_speech_rate = res_pause_ratio = None
    if res_mask is not None and np.isfinite(f0_frames).any():
        res_f0_st = audio.per_second(audio.hz_to_semitones(f0_frames), audio.FRAME_MS, seconds, "median")
    if res_mask is not None and np.isfinite(rms_frames).any():
        res_rms = audio.per_second(rms_frames, audio.FRAME_MS, seconds, "mean")
    if res_mask is not None and audio_used:
        res_speech_rate = audio.speech_rate_per_second(res_level, res_mask, seconds)
        res_pause_ratio = audio.intra_speech_pause_ratio(
            res_phonation_mask if res_phonation_mask is not None else res_mask, seconds
        )

    # ---------- расшифровка
    transcript: list[TranscriptSegment] = []
    transcript_failure: str | None = None
    if whisper is not None and audio_used:
        update = progress.phase("transcript")
        todo = [(t, r) for t, r in mic_tracks if r == "respondent" or spec.transcribe_interviewer]
        total_ms = sum((t.get("duration_ms") or duration_ms) for t, _ in todo) or 1
        done_ms = 0.0
        for track, role in todo:
            length = track.get("duration_ms") or duration_ms
            try:
                samples = decode(track)
                if samples is not None:
                    found = transcribe.transcribe_track(
                        whisper,
                        samples,
                        track_id=track["id"],
                        speaker=_speaker(role),
                        offset_ms=track["offset_ms"],
                        config=transcribe_config,
                        progress=lambda f, base=done_ms, span=length: update((base + f * span) / total_ms),
                    )
                    own_mask = res_mask if role == "respondent" else int_mask
                    transcript += (
                        transcribe.keep_spoken(found, own_mask, audio.FRAME_MS) if own_mask is not None else found
                    )
            except Exception as exc:
                log.exception("transcription failed")
                transcript_failure = error_detail(exc)
            done_ms += length
        progress.finish("transcript")
    if not spec.transcribe_enabled:
        modules.append(ModuleStatus(key="transcript", state="skipped", reason="disabled"))
    elif not mic_tracks or not ffmpeg:
        modules.append(ModuleStatus(key="transcript", state="skipped", reason="no_track"))
    elif whisper is None:
        missing: ModuleReason = "not_installed" if optional.import_faster_whisper() is None else "model_missing"
        modules.append(ModuleStatus(key="transcript", state="skipped", reason=missing))
    elif transcript_failure and not transcript:
        modules.append(ModuleStatus(key="transcript", state="failed", reason="error", detail=transcript_failure))
    else:
        modules.append(ModuleStatus(key="transcript", state="used", detail=spec.whisper_model))
    transcript_model = ModelRef(
        name=f"faster-whisper-{spec.whisper_model}",
        version="1",
        modality="speech",
        task="transcript,word_timestamps",
        license="MIT",
        trained_on="OpenAI Whisper (веб-данные, 680 тыс. часов)",
        calibrated=False,
    )
    transcript_ok = any(m.key == "transcript" and m.state == "used" for m in modules)
    if transcript_ok:
        models.append(transcript_model)
    transcript.sort(key=lambda s: s.offset_ms)

    # ---------- экран
    screen_activity = np.full(seconds, np.nan, dtype=np.float32)
    revisits: list[int] = []
    bursts: list[int] = []
    screen_result_found = False
    if res_screen and ffmpeg:
        update = progress.phase("screen")
        try:
            for track in res_screen:
                span = max(1, math.ceil((track.get("duration_ms") or duration_ms) / 1000))
                result = screen.analyze_screen(ffmpeg, Path(spec.paths[track["id"]]), span, progress=update)
                _place_seconds(screen_activity, result.activity, track["offset_ms"])
                revisits += [t + track["offset_ms"] for t in result.revisits_ms]
                bursts += [t + track["offset_ms"] for t in result.bursts_ms]
                screen_result_found = True
                records.setdefault("screen", []).extend(_screen_records(track, result.activity, track["offset_ms"]))
            modules.append(ModuleStatus(key="screen", state="used"))
            models.append(
                ModelRef(
                    name="frame-difference+dhash",
                    version="1",
                    modality="screen",
                    task="screen_activity,revisits",
                    license="код проекта",
                    trained_on=None,
                    calibrated=False,
                )
            )
        except Exception as exc:
            log.exception("screen analysis failed")
            modules.append(ModuleStatus(key="screen", state="failed", reason="error", detail=error_detail(exc)))
            screen_result_found = False
        progress.finish("screen")
    else:
        modules.append(
            ModuleStatus(key="screen", state="skipped", reason="no_ffmpeg" if res_screen and not ffmpeg else "no_track")
        )

    # ---------- лицо
    face_series: face.FaceResult | None = None
    if not spec.face_enabled:
        modules.append(ModuleStatus(key="face", state="skipped", reason="disabled"))
    elif not res_cam or not ffmpeg:
        modules.append(ModuleStatus(key="face", state="skipped", reason="no_ffmpeg" if res_cam else "no_track"))
    elif optional.import_mediapipe() is None:
        modules.append(ModuleStatus(key="face", state="skipped", reason="not_installed"))
    elif not optional.face_model_path(models_dir).is_file():
        modules.append(ModuleStatus(key="face", state="skipped", reason="model_missing"))
    else:
        update = progress.phase("face")
        try:
            for track in res_cam:
                span = max(1, math.ceil((track.get("duration_ms") or duration_ms) / 1000))
                result = face.analyze_face(
                    ffmpeg, Path(spec.paths[track["id"]]), optional.face_model_path(models_dir), span, progress=update
                )
                if result is None:
                    continue
                face_series = _merge_face(face_series, result, track["offset_ms"], seconds)
                records.setdefault("face", []).extend(_face_records(track, result, track["offset_ms"]))
            if face_series is None:
                modules.append(ModuleStatus(key="face", state="skipped", reason="error", detail="face_not_found"))
            else:
                modules.append(ModuleStatus(key="face", state="used"))
                models.append(
                    ModelRef(
                        name="mediapipe-face-landmarker",
                        version="float16/1",
                        modality="face",
                        task="blendshapes,head_pose",
                        license="код: Apache-2.0; веса: см. docs/LICENSES.md",
                        trained_on=None,
                        calibrated=False,
                    )
                )
        except Exception as exc:
            log.exception("face analysis failed")
            modules.append(ModuleStatus(key="face", state="failed", reason="error", detail=error_detail(exc)))
            face_series = None
        progress.finish("face")

    if not any(m.state == "used" for m in modules):
        raise AnalysisError("no_usable_tracks", "; ".join(f"{m.key}:{m.reason or m.state}" for m in modules))

    # ---------- сводка
    stages = [
        insights.StageSpan(
            stage_id=item["stage_id"],
            path=item["path"],
            start_ms=item["offset_ms"],
            end_ms=item["end_offset_ms"] if item.get("end_offset_ms") is not None else duration_ms,
        )
        for item in manifest.get("stage_timeline", [])
        if item.get("offset_ms") is not None
    ]
    pauses = [
        (p["offset_ms"], p["end_offset_ms"] if p.get("end_offset_ms") is not None else duration_ms)
        for p in manifest.get("pauses", [])
        if p.get("offset_ms") is not None
    ]
    marks = [(m["id"], m["offset_ms"]) for m in manifest.get("marks", []) if m.get("offset_ms") is not None]
    device_tracks = _device_tracks(manifest, seconds, duration_ms)
    inputs = insights.Inputs(
        interview_id=manifest["interview"]["id"],
        duration_ms=duration_ms,
        language=spec.language or "auto",
        stages=stages,
        pauses=pauses,
        marks=marks,
        respondent_mask=res_mask,
        interviewer_mask=int_mask,
        res_f0_st=res_f0_st,
        res_rms_db=res_rms,
        res_speech_rate=res_speech_rate,
        res_pause_ratio=res_pause_ratio,
        res_alpha_ratio=res_alpha_ratio,
        device_tracks=device_tracks,
        screen_activity=screen_activity if screen_result_found else None,
        screen_revisits_ms=revisits,
        screen_bursts_ms=bursts,
        face=face_series,
        transcript=transcript,
        transcript_used=transcript_ok,
        modules=modules,
        models=models,
        manifest_sha256=spec.manifest_sha256
        or hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest(),
        consent=spec.consent,
        now=datetime.now(UTC),
    )
    report = insights.build_report(inputs)

    # ---------- запись файлов
    (out / "report.json").write_text(report.model_dump_json(), encoding="utf-8", newline="\n")
    if transcript_ok:
        document = Transcript(
            interview_id=report.interview_id,
            language=spec.language or "auto",
            model=transcript_model,
            segments=transcript,
        )
        (out / "transcript.json").write_text(document.model_dump_json(), encoding="utf-8", newline="\n")
    if audio_used and res_mask is not None:
        records["voice"] = _voice_records(res_mic, int_mic, res_mask, int_mask, res_f0_st, res_rms, seconds)
    for name, items in records.items():
        if items:
            _write_jsonl(out / f"signals-{name}.jsonl", items)
    emit({"event": "progress", "phase": "done", "fraction": 1.0})
    return report


def _device_tracks(manifest: dict[str, Any], seconds: int, duration_ms: int) -> dict[str, np.ndarray]:
    """Посекундные бинарные дорожки (0/1) активности устройств обоих участников из manifest.tracks."""
    specs = (
        ("respondent_mic", "respondent", "microphone"),
        ("respondent_camera", "respondent", "camera"),
        ("respondent_screen", "respondent", "screen"),
        ("interviewer_mic", "interviewer", "microphone"),
        ("interviewer_camera", "interviewer", "camera"),
    )
    out = {key: np.zeros(seconds, dtype=np.float32) for key, _, _ in specs}
    lookup = {(role, source): key for key, role, source in specs}
    for track in manifest.get("tracks", []):
        if not track.get("primary", True):
            continue
        key = lookup.get((track.get("role"), track.get("source")))
        start_ms = track.get("offset_ms")
        if key is None or start_ms is None:
            continue
        end_ms = track.get("end_offset_ms")
        if end_ms is None:
            dur = track.get("duration_ms")
            end_ms = start_ms + dur if dur is not None else duration_ms
        a = max(0, int(start_ms) // 1000)
        b = min(seconds, max(a + 1, -(-int(end_ms) // 1000)))
        if b > a:
            out[key][a:b] = 1.0
    return out


def _speaker(role: str) -> Speaker:
    return "respondent" if role == "respondent" else "interviewer"


def _merge_face(current: face.FaceResult | None, new: face.FaceResult, offset_ms: int, seconds: int) -> face.FaceResult:
    """Кладёт посекундные ряды лица дорожки на общую шкалу (при нескольких дорожках — последняя перекрывает)."""

    def placed(series: np.ndarray, base: np.ndarray | None) -> np.ndarray:
        target = np.full(seconds, np.nan, dtype=np.float32) if base is None else base.copy()
        _place_seconds(target, series, offset_ms)
        return target

    names = set(new.blend) | (set(current.blend) if current else set())
    gaze_motion = (
        placed(new.gaze_motion, current.gaze_motion if current else None)
        if new.gaze_motion is not None
        else (current.gaze_motion if current else None)
    )
    blink_rate = (
        placed(new.blink_rate, current.blink_rate if current else None)
        if new.blink_rate is not None
        else (current.blink_rate if current else None)
    )
    return face.FaceResult(
        presence=placed(new.presence, current.presence if current else None),
        size_ratio=placed(new.size_ratio, current.size_ratio if current else None),
        yaw=placed(new.yaw, current.yaw if current else None),
        pitch=placed(new.pitch, current.pitch if current else None),
        roll=placed(new.roll, current.roll if current else None),
        head_motion=placed(new.head_motion, current.head_motion if current else None),
        gaze_off=placed(new.gaze_off, current.gaze_off if current else None),
        blend={
            name: placed(new.blend[name], current.blend.get(name) if current else None)
            for name in names
            if name in new.blend
        },
        gaze_motion=gaze_motion,
        blink_rate=blink_rate,
    )


def _finite(value: float | np.floating | None) -> float | None:
    return None if value is None or not np.isfinite(value) else float(value)


def _screen_records(track: dict[str, Any], activity: np.ndarray, offset_ms: int) -> list[SignalRecord]:
    return [
        SignalRecord(
            track_id=track["id"],
            modality="screen",
            model="frame-difference",
            model_version="1",
            offset_ms=offset_ms + second * 1000,
            end_offset_ms=offset_ms + (second + 1) * 1000,
            signals={"screen.activity": min(1.0, float(value))},
            quality=1.0,
        )
        for second, value in enumerate(activity)
        if np.isfinite(value)
    ]


def _face_records(track: dict[str, Any], result: face.FaceResult, offset_ms: int) -> list[SignalRecord]:
    records: list[SignalRecord] = []
    for second in range(len(result.presence)):
        presence = _finite(result.presence[second])
        if presence is None:
            continue
        signals: dict[str, float | None] = {"face.presence": presence}
        if presence > 0:
            signals |= {
                "face.size_ratio": _finite(min(1.0, float(result.size_ratio[second]))),
                "head.yaw": _finite(result.yaw[second]),
                "head.pitch": _finite(result.pitch[second]),
                "head.roll": _finite(result.roll[second]),
            }
            for name, series in result.blend.items():
                value = _finite(series[second])
                if value is not None:
                    signals[f"blendshape.{name}"] = min(1.0, max(0.0, value))
        records.append(
            SignalRecord(
                track_id=track["id"],
                modality="face",
                model="mediapipe-face-landmarker",
                model_version="float16/1",
                offset_ms=offset_ms + second * 1000,
                end_offset_ms=offset_ms + (second + 1) * 1000,
                signals=signals,
                quality=presence,
                quality_flags=[] if presence >= 0.5 else ["face_not_found"],
                abstain=presence == 0,
            )
        )
    return records


def _voice_records(
    res_mic: list[dict[str, Any]],
    int_mic: list[dict[str, Any]],
    res_mask: np.ndarray,
    int_mask: np.ndarray | None,
    f0_st: np.ndarray | None,
    rms: np.ndarray | None,
    seconds: int,
) -> list[SignalRecord]:
    """Голос респондента по секундам: идёт ли речь, громкость, основной тон. Ведущему оценки голоса не считаем."""
    if not res_mic:
        return []
    per = FRAMES_PER_SECOND
    track_id = res_mic[0]["id"]
    records: list[SignalRecord] = []
    for second in range(min(seconds, len(res_mask) // per)):
        share = float(res_mask[second * per : (second + 1) * per].mean())
        interviewer = float(int_mask[second * per : (second + 1) * per].mean()) if int_mask is not None else 0.0
        signals: dict[str, float | None] = {"speech.active": share}
        if rms is not None and np.isfinite(rms[second]):
            signals["voice.rms_db"] = float(np.clip(rms[second], -120, 0))
        if f0_st is not None and np.isfinite(f0_st[second]):
            signals["voice.f0_hz"] = float(np.clip(100 * 2 ** (f0_st[second] / 12), 0, 1000))
        flags = ["interviewer_speaking"] if interviewer >= 0.2 and share > 0 else []
        records.append(
            SignalRecord(
                track_id=track_id,
                modality="voice",
                model="viadook-voice",
                model_version="1",
                offset_ms=second * 1000,
                end_offset_ms=(second + 1) * 1000,
                signals=signals,
                quality=0.3 if flags else 1.0,
                quality_flags=flags,  # pyright: ignore[reportArgumentType]
            )
        )
    return records


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python -m viadook_processing.experimental.runner job.json", file=sys.stderr)
        return 2

    def emit(event: dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(event) + "\n")  # ASCII: не зависит от кодировки консоли
        sys.stdout.flush()

    try:
        report = run_job(JobSpec.load(Path(argv[1])), emit)
    except AnalysisError as exc:
        emit({"event": "error", "code": exc.code, "detail": exc.detail})
        return 1
    except Exception as exc:
        log.exception("analysis crashed")
        emit({"event": "error", "code": "analysis_failed", "detail": error_detail(exc, 300)})
        return 1
    emit(
        {
            "event": "done",
            "modules": [m.model_dump() for m in report.modules],
            "moments": len(report.moments),
            "stages": len(report.stages),
        }
    )
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, stream=sys.stderr)
    raise SystemExit(main(sys.argv))
