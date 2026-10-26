"""Формат результатов анализа и эталонная сборка оценки (ANALYSIS_FORMAT.md)."""

import json
import math
import uuid
from pathlib import Path
from typing import ClassVar

import pytest
from pydantic import ValidationError

from app.analysis import schema
from app.analysis.build import InputError, build_in_directory
from app.analysis.pipeline import PipelineConfig, build_assessment
from app.analysis.schema import Assessment, SignalRecord

DURATION = 100_000
CONFIG = PipelineConfig(baseline_windows=80, baseline_min_windows=40)


def manifest() -> dict:
    return {
        "interview": {"id": "iv-1", "duration_ms": DURATION},
        "tracks": [
            {"id": "cam", "role": "respondent", "primary": True},
            {"id": "mic", "role": "respondent", "primary": True},
            {"id": "spare", "role": "respondent", "primary": False},
            {"id": "icam", "role": "interviewer", "primary": True},
        ],
        "stage_timeline": [
            {"stage_id": "intro", "path": ["Введение"], "offset_ms": 0, "end_offset_ms": 50_000},
            {"stage_id": "tasks", "path": ["Задачи"], "offset_ms": 50_000, "end_offset_ms": None},
        ],
        "pauses": [{"offset_ms": 20_000, "end_offset_ms": 25_000}],
        "marks": [{"id": "m1", "offset_ms": 61_000}, {"id": "m-far", "offset_ms": 90_000}],
    }


def noise(i: int) -> float:
    return 0.03 * math.sin(i * 12.9898) + 0.02 * math.sin(i * 78.233)


def record(i: int, valence: float, *, track: str = "cam", quality: float = 0.9, **extra) -> SignalRecord:
    return SignalRecord(
        track_id=track,
        modality="face",
        model="face-v",
        model_version="1",
        offset_ms=i * 500,
        end_offset_ms=i * 500 + 1000,
        signals={"valence": valence, "arousal": 0.1 + noise(i + 7), "blendshape.browDownLeft": 0.1 + noise(i)},
        quality=quality,
        **extra,
    )


def scenario() -> list[SignalRecord]:
    records = []
    for i in range(DURATION // 500 - 1):
        t = i * 500
        valence = 0.1 + noise(i)
        if 60_000 <= t < 68_000:
            valence = -0.5 + noise(i)  # заметное снижение
        if 50_000 <= t < 55_000:
            records.append(record(i, valence, quality=0.1, quality_flags=["face_not_found"]))  # лицо потеряно
            continue
        if 80_000 <= t < 81_000:
            valence = -0.5  # короткий всплеск: слишком короткий для эпизода
        records.append(record(i, valence))
    return records


def test_finds_the_drop_and_ignores_noise_pauses_and_blips():
    result = build_assessment(manifest(), scenario(), CONFIG, manifest_sha256="x" * 64, analysis_consent=True)
    kinds = [(e.kind, e.offset_ms, e.end_offset_ms) for e in result.episodes if e.kind.startswith("valence")]
    assert len(kinds) == 1
    kind, start, end = kinds[0]
    assert kind == "valence_drop" and 59_000 <= start <= 61_000 and 67_500 <= end <= 69_500

    episode = next(e for e in result.episodes if e.kind == "valence_drop")
    assert episode.peak_z < -2 and 0 < episode.strength <= 1
    assert episode.stage_id == "tasks" and episode.mark_ids == ["m1"]
    assert episode.evidence and episode.evidence[0].signal == "valence"
    assert "по лицу" in episode.wording and "эмоци" not in episode.wording.lower()


def test_pause_and_bad_quality_windows_abstain_instead_of_zero():
    result = build_assessment(manifest(), scenario(), CONFIG)
    by_time = {w.offset_ms: w for w in result.windows}
    assert by_time[22_000].in_pause and by_time[22_000].state == "abstain" and by_time[22_000].valence is None
    lost = by_time[52_000]
    assert lost.state == "abstain" and "face_not_found" in lost.quality_flags and not lost.in_pause
    assert by_time[10_000].state == "observed" and by_time[10_000].valence is not None

    coverage = result.summary.coverage
    assert coverage.paused_ms == 5_000
    assert 4_000 <= coverage.abstained_ms <= 6_000
    assert 0.9 < coverage.observed_ratio < 1


def test_stage_summaries_split_the_interview():
    result = build_assessment(manifest(), scenario(), CONFIG)
    intro, tasks = result.stages
    assert intro.stage_id == "intro" and tasks.stage_id == "tasks"
    assert intro.summary.episode_counts == {} and tasks.summary.episode_counts == {"valence_drop": 1}
    assert tasks.summary.top_episode_ids == [e.id for e in result.episodes if e.kind == "valence_drop"]
    assert tasks.summary.mean_valence is not None and tasks.summary.mean_valence < intro.summary.mean_valence  # type: ignore[operator]


def test_other_tracks_are_not_assessed():
    records = [record(i, -0.9, track="icam") for i in range(180)] + [record(i, 0.9, track="spare") for i in range(180)]
    result = build_assessment(manifest(), records, CONFIG)
    assert all(w.state == "abstain" for w in result.windows)
    assert result.episodes == []


def test_without_enough_data_there_is_no_norm_and_no_episodes():
    records = [r for r in scenario() if r.offset_ms < 4_000 or 58_000 <= r.offset_ms < 70_000]
    result = build_assessment(manifest(), records, CONFIG)
    assert result.episodes == []
    assert result.provenance.config["baseline"]["valence"] is None
    assert all(w.valence is None or w.valence.z is None for w in result.windows)


def test_two_models_are_fused_by_quality_and_agree_on_the_episode():
    voice = [
        SignalRecord(
            track_id="mic",
            modality="voice",
            model="voice-v",
            model_version="2",
            offset_ms=i * 500,
            end_offset_ms=i * 500 + 1000,
            signals={"valence": (-0.4 if 60_000 <= i * 500 < 68_000 else 0.0) + noise(i + 3), "voice.f0_hz": 180.0},
            quality=0.8,
        )
        for i in range(DURATION // 500 - 1)
    ]
    result = build_assessment(manifest(), scenario() + voice, CONFIG)
    drop = next(e for e in result.episodes if e.kind == "valence_drop")
    assert {e.modality for e in drop.evidence} <= {"face", "voice"}
    window = next(w for w in result.windows if w.offset_ms == 10_000)
    assert window.valence is not None and window.valence.confidence > 0.9  # два свидетельства сильнее одного
    assert {m.name for m in result.provenance.models} == {"face-v", "voice-v"}


def test_assessment_is_valid_and_reproducible_json():
    one = build_assessment(manifest(), scenario(), CONFIG, manifest_sha256="a" * 64)
    two = build_assessment(manifest(), scenario(), CONFIG, manifest_sha256="a" * 64)
    assert one.model_dump(exclude={"provenance": {"generated_at"}}) == two.model_dump(
        exclude={"provenance": {"generated_at"}}
    )
    dumped = json.loads(json.dumps(one.model_dump(mode="json")))
    assert Assessment.model_validate(dumped) == one
    assert one.limitations and one.provenance.config["hop_ms"] == 500


class TestSignalRecord:
    base: ClassVar[dict] = {
        "track_id": "cam",
        "modality": "face",
        "model": "m",
        "model_version": "1",
        "offset_ms": 0,
        "end_offset_ms": 1000,
        "quality": 0.5,
    }

    def make(self, **over):
        return SignalRecord.model_validate({**self.base, "signals": {"valence": 0.1}, **over})

    def test_accepts_known_and_extension_signals(self):
        record_ = self.make(
            signals={"valence": 0.2, "au.AU12": 3.5, "blendshape.jawOpen": 0.3, "x.my": 99.0, "voice.f0_hz": None}
        )
        assert record_.signals["x.my"] == 99.0

    @pytest.mark.parametrize(
        "signals",
        [
            {"mood": 0.1},
            {"valence": 1.5},
            {"au.AU12": 6.0},
            {"voice.f0_hz": -1.0},
            {"au.": 1.0},
            {"valence": float("nan")},
        ],
    )
    def test_rejects_unknown_or_out_of_range(self, signals):
        with pytest.raises(ValidationError):
            self.make(signals=signals)

    def test_rejects_bad_window_quality_and_extra_fields(self):
        for over in ({"end_offset_ms": 0}, {"quality": 1.2}, {"unexpected": 1}, {"quality_flags": ["unknown"]}):
            with pytest.raises(ValidationError):
                self.make(**over)


def write_interview(root: Path, records: list[SignalRecord], extra_lines: list[str] | None = None) -> None:
    (root / "analysis").mkdir()
    (root / "manifest.json").write_text(json.dumps(manifest()), encoding="utf-8")
    lines = [r.model_dump_json() for r in records] + (extra_lines or [])
    (root / "analysis" / "face-v.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


def test_build_in_directory_writes_a_valid_file(tmp_path):
    write_interview(tmp_path, scenario())
    result = build_in_directory(tmp_path, consent=True)
    written = json.loads((tmp_path / "analysis" / "assessment.json").read_text(encoding="utf-8"))
    assert Assessment.model_validate(written) == result
    assert result.provenance.analysis_consent is True and len(result.provenance.manifest_sha256) == 64


def test_build_in_directory_names_the_bad_line_and_unknown_tracks(tmp_path):
    write_interview(tmp_path, [], extra_lines=['{"track_id": "cam"}'])
    with pytest.raises(InputError, match=r"face-v\.jsonl:1"):
        build_in_directory(tmp_path)

    other = tmp_path / "other"
    other.mkdir()
    write_interview(other, [record(0, 0.1, track="ghost")])
    with pytest.raises(InputError, match="unknown track_id"):
        build_in_directory(other)


def test_schema_files_are_up_to_date():
    assert schema.SIGNALS_SCHEMA_PATH.read_text(encoding="utf-8") == schema._text(schema.signals_json_schema())
    assert schema.ASSESSMENT_SCHEMA_PATH.read_text(encoding="utf-8") == schema._text(schema.assessment_json_schema())


async def test_worker_stops_process_when_progress_update_fails(monkeypatch, tmp_path):
    # Сбой записи прогресса не должен оставлять процесс анализа работать над удалённой временной папкой.
    from app.core.config import get_settings
    from app.workers import analysis as worker

    seen: dict[str, bool] = {}

    async def fake_prepare(*_args: object) -> Path:
        return tmp_path / "job.json"

    def fake_process(_job, events, cancel, _timeout):
        seen["stopped"] = cancel.wait(timeout=10)
        events.put(None)
        return 0, "", False

    async def failing_update(*_args: object, **_values: object) -> None:
        raise RuntimeError("db down")

    monkeypatch.setattr(worker, "_prepare", fake_prepare)
    monkeypatch.setattr(worker, "_run_process", fake_process)
    monkeypatch.setattr(worker, "_update", failing_update)
    with pytest.raises(RuntimeError, match="db down"):
        await worker.run_one(uuid.uuid4(), get_settings())
    assert seen == {"stopped": True}


async def test_worker_stops_and_stores_nothing_when_the_run_was_taken_over(monkeypatch, tmp_path):
    # Воркер завис, запуск вернули в очередь и взял другой: старый прекращает работу и не пишет результат.
    from app.core.config import get_settings
    from app.workers import analysis as worker

    seen: dict[str, bool] = {}
    stored: list[object] = []

    async def fake_prepare(*_args: object) -> Path:
        return tmp_path / "job.json"

    def fake_process(_job, events, cancel, _timeout):
        seen["stopped"] = cancel.wait(timeout=10)
        events.put(None)
        return 0, "", False

    async def lost_update(*_args: object, **_values: object) -> None:
        raise worker.LostRunError("taken over")

    async def fake_store(*args: object) -> None:
        stored.append(args)

    monkeypatch.setattr(worker, "_prepare", fake_prepare)
    monkeypatch.setattr(worker, "_run_process", fake_process)
    monkeypatch.setattr(worker, "_update", lost_update)
    monkeypatch.setattr(worker, "_store", fake_store)
    with pytest.raises(worker.LostRunError):
        await worker.run_one(uuid.uuid4(), get_settings(), attempt=1)
    assert seen == {"stopped": True} and stored == []


async def test_lost_run_is_dropped_without_failing_the_new_owner(monkeypatch):
    from app.workers import analysis as worker

    run_id = uuid.uuid4()
    failed: list[object] = []

    async def no_requeue(_settings: object) -> int:
        return 0

    async def claim() -> worker.Claim:
        return worker.Claim(run_id, 1)

    async def lost(*_args: object, **_kwargs: object) -> None:
        raise worker.LostRunError("taken over")

    async def record_fail(*args: object, **kwargs: object) -> None:
        failed.append((args, kwargs))

    monkeypatch.setattr(worker, "requeue_stale", no_requeue)
    monkeypatch.setattr(worker, "claim_next", claim)
    monkeypatch.setattr(worker, "run_one", lost)
    monkeypatch.setattr(worker, "_fail", record_fail)
    assert await worker.analysis_once() is True
    assert failed == []


async def test_worker_keeps_result_when_timer_fires_after_clean_exit(monkeypatch, tmp_path):
    # Таймер сработал ровно в момент успешного завершения процесса: результат сохраняется, а не «timeout».
    from app.core.config import get_settings
    from app.workers import analysis as worker

    updates: list[dict[str, object]] = []
    stored: list[uuid.UUID] = []

    async def fake_prepare(*_args: object) -> Path:
        return tmp_path / "job.json"

    def fake_process(_job, events, _cancel, _timeout):
        events.put({"event": "done"})
        events.put(None)
        return 0, "", True

    async def record_update(_run_id: uuid.UUID, **values: object) -> None:
        updates.append(values)

    async def fake_store(run_id: uuid.UUID, *_args: object) -> None:
        stored.append(run_id)

    monkeypatch.setattr(worker, "_prepare", fake_prepare)
    monkeypatch.setattr(worker, "_run_process", fake_process)
    monkeypatch.setattr(worker, "_update", record_update)
    monkeypatch.setattr(worker, "_store", fake_store)
    run_id = uuid.uuid4()
    await worker.run_one(run_id, get_settings())
    assert stored == [run_id]
    assert all(v.get("error_code") != "timeout" for v in updates)
