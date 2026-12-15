"""Результаты интервью: список файлов, manifest.json, marks.csv (RECORDING_AND_SYNC.md §5, BR-27)."""

import csv
import io
import json
import shutil
import tempfile
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import to_ms
from app.core.errors import NotFoundError
from app.deps import Principal
from app.models import (
    AnalysisRun,
    Client,
    Interview,
    InterviewEvent,
    InterviewStage,
    LocalRecording,
    Mark,
    Project,
    RecordingSegment,
    RespondentSession,
)
from app.models.enums import AnalysisStatus, EventType, InterviewStatus, RecordingOrigin, SegmentStatus, SyncMethod
from app.schemas.results import MediaStateOut, PauseInterval, ResultFileOut, ResultsOut
from app.services.access import ensure_interview_visible
from app.storage.base import StorageBackend

MANIFEST_VERSION = 3


@dataclass
class ResultsData:
    interview: Interview
    client_name: str
    project_name: str
    segments: list[RecordingSegment]
    events: list[InterviewEvent]
    marks: list[Mark]
    stages: dict[uuid.UUID, InterviewStage]
    sessions: list[RespondentSession]
    local: dict[uuid.UUID, LocalRecording] = field(default_factory=dict)  # segment_id -> запись с устройства
    analysis: AnalysisRun | None = None  # последний завершённый и не архивированный анализ

    def number(self, seg: RecordingSegment) -> int:
        """Порядковый номер сегмента для пользователя без «дыр» от неудавшихся стартов (в БД segment_no не меняется)."""
        return _display_numbers(self.segments).get(seg.id, seg.segment_no)


async def load(db: AsyncSession, principal: Principal, interview_id: uuid.UUID) -> ResultsData:
    interview = await db.scalar(
        select(Interview).where(Interview.id == interview_id, Interview.workspace_id == principal.workspace_id)
    )
    if interview is None:
        raise NotFoundError()
    await ensure_interview_visible(db, principal, interview)
    return await collect(db, interview)


async def collect(db: AsyncSession, interview: Interview) -> ResultsData:
    """Всё, что нужно для результатов интервью, без проверки прав (права проверил вызывающий)."""
    interview_id = interview.id
    project = await db.get(Project, interview.project_id)
    client = await db.get(Client, project.client_id) if project else None
    ws = interview.workspace_id
    segments = (
        await db.scalars(
            select(RecordingSegment)
            .where(RecordingSegment.interview_id == interview_id, RecordingSegment.workspace_id == ws)
            .order_by(
                RecordingSegment.role.desc(),
                RecordingSegment.device_key,
                RecordingSegment.source,
                RecordingSegment.segment_no,
            )
        )
    ).all()
    events = (
        await db.scalars(
            select(InterviewEvent).where(InterviewEvent.interview_id == interview_id).order_by(InterviewEvent.seq)
        )
    ).all()
    marks = (await db.scalars(select(Mark).where(Mark.interview_id == interview_id).order_by(Mark.started_at))).all()
    stages = (await db.scalars(select(InterviewStage).where(InterviewStage.interview_id == interview_id))).all()
    sessions = (
        await db.scalars(
            select(RespondentSession)
            .where(RespondentSession.interview_id == interview_id, RespondentSession.workspace_id == ws)
            .order_by(RespondentSession.created_at)
        )
    ).all()
    local = (
        await db.scalars(
            select(LocalRecording).where(LocalRecording.interview_id == interview_id, LocalRecording.workspace_id == ws)
        )
    ).all()
    analysis = await db.scalar(
        select(AnalysisRun)
        .where(
            AnalysisRun.interview_id == interview_id,
            AnalysisRun.workspace_id == ws,
            AnalysisRun.status == AnalysisStatus.DONE,
            AnalysisRun.archived_at.is_(None),
        )
        .order_by(AnalysisRun.finished_at.desc())
        .limit(1)
    )
    return ResultsData(
        analysis=analysis,
        local={r.segment_id: r for r in local},
        interview=interview,
        client_name=client.name if client else "",
        project_name=project.name if project else "",
        segments=list(segments),
        events=list(events),
        marks=list(marks),
        stages={s.id: s for s in stages},
        sessions=list(sessions),
    )


def _is_hidden(seg: RecordingSegment) -> bool:
    return seg.status == SegmentStatus.FAILED and not seg.size_bytes  # неудавшийся старт без данных


def _display_numbers(segments: list[RecordingSegment]) -> dict[uuid.UUID, int]:
    counters: dict[tuple[str, str, str, str], int] = {}
    numbers: dict[uuid.UUID, int] = {}
    for seg in sorted(segments, key=lambda s: (s.role, s.device_key, s.source.value, s.origin, s.segment_no)):
        if _is_hidden(seg):
            continue
        key = (seg.role, seg.device_key, seg.source.value, seg.origin)
        counters[key] = counters.get(key, 0) + 1
        numbers[seg.id] = counters[key]
    return numbers


def file_name(seg: RecordingSegment, number: int | None = None) -> str:
    ext = PurePosixPath(seg.storage_key).suffix if seg.storage_key else ""
    origin = "local-" if seg.origin == RecordingOrigin.CLIENT_LOCAL.value else ""
    return f"{seg.role}-{seg.device_key}-{seg.source.value}-{origin}{number or seg.segment_no}{ext}"


def pauses(data: ResultsData) -> list[PauseInterval]:
    """Интервалы паузы из журнала событий; незакрытая пауза завершённого интервью заканчивается вместе с ним."""
    result: list[PauseInterval] = []
    open_: PauseInterval | None = None
    for e in data.events:
        if e.type == EventType.INTERVIEW_PAUSED:
            open_ = PauseInterval(start=e.at, end=None, lost=e.payload.get("lost", []))
            result.append(open_)
        elif e.type == EventType.INTERVIEW_RESUMED and open_ is not None:
            open_.end = e.at
            open_ = None
    if open_ is not None and data.interview.ended_at is not None:
        open_.end = data.interview.ended_at
    return result


def _has_file(seg: RecordingSegment) -> bool:
    return seg.status != SegmentStatus.FAILED and seg.storage_key is not None and (seg.size_bytes or 0) > 0


def _covered(seg: RecordingSegment, others: list[RecordingSegment]) -> bool:
    """Серверный сегмент почти целиком (≥ 50 %) перекрыт записью с устройства — показывать его вместо неё незачем."""
    if seg.started_at is None or seg.ended_at is None or seg.ended_at <= seg.started_at:
        return False
    covered = 0.0
    for o in others:
        if o.started_at is None or o.ended_at is None:
            continue
        lo, hi = max(seg.started_at, o.started_at), min(seg.ended_at, o.ended_at)
        if hi > lo:
            covered += (hi - lo).total_seconds()
    return covered >= 0.5 * (seg.ended_at - seg.started_at).total_seconds()


def primary_ids(data: ResultsData) -> set[uuid.UUID]:
    """Какие сегменты считаются основными. Запись с устройства лучше серверной (качество источника, а не канала);
    серверный сегмент остаётся основным там, где записи с устройства нет."""
    groups: dict[tuple[str, str, str], list[RecordingSegment]] = {}
    for seg in data.segments:
        if _has_file(seg):
            groups.setdefault((seg.role, seg.device_key, seg.source.value), []).append(seg)
    result: set[uuid.UUID] = set()
    for segs in groups.values():
        local = [s for s in segs if s.origin == RecordingOrigin.CLIENT_LOCAL.value]
        for seg in segs:
            if seg.origin == RecordingOrigin.CLIENT_LOCAL.value or not _covered(seg, local):
                result.add(seg.id)
    return result


def sync_info(data: ResultsData, seg: RecordingSegment) -> dict[str, Any]:
    rec = data.local.get(seg.id)
    if rec is None:
        return {
            "method": SyncMethod.SERVER_CLOCK.value,
            "error_ms": None,
            "drift_ppm": None,
            "confidence": None,
            "clock_rtt_ms": None,
            "warnings": [],
        }
    return {
        "method": rec.sync_method or SyncMethod.CLIENT_CLOCK.value,
        "error_ms": rec.sync_error_ms,
        "drift_ppm": rec.sync_drift_ppm,
        "confidence": rec.sync_confidence,
        "clock_rtt_ms": rec.clock_rtt_ms,
        "warnings": (rec.sync_details or {}).get("warnings", []),
    }


def build_results(data: ResultsData) -> ResultsOut:
    primary = primary_ids(data)
    files = [
        ResultFileOut(
            id=s.id,
            role=s.role,
            device=s.device_key,
            source=s.source,
            kind=s.kind,
            segment_no=data.number(s),
            file_name=file_name(s, data.number(s)),
            mime_type=s.mime_type,
            status=s.status,
            started_at=s.started_at,
            ended_at=s.ended_at,
            duration_ms=s.duration_ms,
            size_bytes=s.size_bytes,
            available=_has_file(s),
            origin=s.origin,
            primary=s.id in primary,
            sync_method=sync_info(data, s)["method"],
            sync_error_ms=sync_info(data, s)["error_ms"],
        )
        for s in data.segments
        if not _is_hidden(s)  # неудавшийся старт без данных не показываем
    ]
    available = [f for f in files if f.available]
    return ResultsOut(
        interview_id=data.interview.id,
        status=data.interview.status,
        files=files,
        track_file_count=len(available),
        total_download_count=len(available) + 2,  # + manifest.json + marks.csv
        total_size_bytes=sum(f.size_bytes or 0 for f in available),
        marks_count=len(data.marks),
        pauses=pauses(data),
        media_states=[
            MediaStateOut(
                at=event.at,
                participant=event.payload["participant"],
                source="microphone",
                muted=event.payload["muted"],
            )
            for event in data.events
            if event.type == EventType.MEDIA_STATE_CHANGED
            and event.payload.get("source") == "microphone"
            and event.payload.get("participant") in {"interviewer", "respondent"}
            and isinstance(event.payload.get("muted"), bool)
        ],
        started_at=data.interview.started_at,
        ended_at=data.interview.ended_at,
    )


def _origin_ms(data: ResultsData) -> int | None:
    return to_ms(data.interview.started_at) if data.interview.started_at else None


def _offset(dt: datetime | None, origin: int | None) -> int | None:
    return to_ms(dt) - origin if dt is not None and origin is not None else None


def _stage_path(data: ResultsData, stage_id: uuid.UUID | None) -> list[str]:
    stage = data.stages.get(stage_id) if stage_id else None
    if stage is None:
        return []
    parent = data.stages.get(stage.parent_id) if stage.parent_id else None
    return [parent.title, stage.title] if parent else [stage.title]


def _stage_title(data: ResultsData, stage_id: uuid.UUID | None) -> str | None:
    path = _stage_path(data, stage_id)
    return " / ".join(path) if path else None


def _duration(start: datetime | None, end: datetime | None) -> int | None:
    return to_ms(end) - to_ms(start) if start is not None and end is not None else None


def _ordered_stages(data: ResultsData) -> list[InterviewStage]:
    groups = sorted((st for st in data.stages.values() if st.parent_id is None), key=lambda st: st.position)
    ordered: list[InterviewStage] = []
    for group in groups:
        ordered.append(group)
        ordered.extend(
            sorted((st for st in data.stages.values() if st.parent_id == group.id), key=lambda st: st.position)
        )
    return ordered


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat().replace("+00:00", "Z") if dt is not None else None


def build_manifest(data: ResultsData) -> dict[str, Any]:
    """Собирает manifest.json по контракту `app/schemas/manifest.py` (версия 2, дополняет версию 1 новыми полями)."""
    i = data.interview
    origin = _origin_ms(data)
    tracks = []
    primary = primary_ids(data)
    for s in data.segments:
        if not _has_file(s):
            continue
        tracks.append(
            {
                "id": str(s.id),
                "role": s.role,
                "device": s.device_key,
                "source": s.source.value,
                "kind": s.kind.value,
                "segment_no": data.number(s),
                "origin": s.origin,
                "primary": s.id in primary,
                "sync": sync_info(data, s),
                "file": file_name(s, data.number(s)),
                "mime_type": s.mime_type,
                "codec": s.codec,
                "start_ms": to_ms(s.started_at) if s.started_at else None,
                "end_ms": to_ms(s.ended_at) if s.ended_at else None,
                "offset_ms": _offset(s.started_at, origin),
                "end_offset_ms": _offset(s.ended_at, origin),
                "duration_ms": s.duration_ms,
                "size_bytes": s.size_bytes,
            }
        )
    marks = [
        {
            "id": str(m.id),
            "kind": m.kind.value,
            "stage_id": str(m.stage_id) if m.stage_id else None,
            "stage": _stage_title(data, m.stage_id),
            "stage_path": _stage_path(data, m.stage_id),
            "label": m.label,
            "comment": m.comment,
            "start_ms": to_ms(m.started_at),
            "end_ms": to_ms(m.ended_at) if m.ended_at else None,
            "offset_ms": _offset(m.started_at, origin),
            "end_offset_ms": _offset(m.ended_at, origin),
            "duration_ms": _duration(m.started_at, m.ended_at),
        }
        for m in data.marks
    ]
    stage_timeline = [
        {
            "stage_id": str(m.stage_id),
            "path": _stage_path(data, m.stage_id),
            "start_ms": to_ms(m.started_at),
            "end_ms": to_ms(m.ended_at) if m.ended_at else None,
            "offset_ms": _offset(m.started_at, origin),
            "end_offset_ms": _offset(m.ended_at, origin),
            "duration_ms": _duration(m.started_at, m.ended_at),
        }
        for m in data.marks
        if m.kind.value == "interval" and m.stage_id is not None
    ]
    pause_intervals = pauses(data)
    pause_list = [
        {
            "start_ms": to_ms(p.start),
            "end_ms": to_ms(p.end) if p.end else None,
            "offset_ms": _offset(p.start, origin),
            "end_offset_ms": _offset(p.end, origin),
            "duration_ms": _duration(p.start, p.end),
            "lost": p.lost,
        }
        for p in pause_intervals
    ]
    events = [
        {
            "seq": e.seq,
            "at_ms": to_ms(e.at),
            "offset_ms": _offset(e.at, origin),
            "type": e.type.value,
            "payload": e.payload,
        }
        for e in data.events
    ]

    # Единая хронология: при равном времени сначала концы, затем начала, затем метки
    rank = {
        "track_end": 0,
        "stage_end": 0,
        "pause_end": 0,
        "track_start": 1,
        "stage_start": 1,
        "pause_start": 1,
        "mark": 2,
    }
    timeline: list[dict[str, Any]] = []

    def add(kind: str, at: datetime | None, ref_id: str | None, title: str | None, path: list[str] | None = None):
        if at is not None:
            timeline.append(
                {
                    "offset_ms": _offset(at, origin),
                    "at_ms": to_ms(at),
                    "type": kind,
                    "ref_id": ref_id,
                    "title": title,
                    "stage_path": path,
                }
            )

    for s in data.segments:
        if _has_file(s):
            label = f"{s.role}/{s.device_key}/{s.source.value}"
            add("track_start", s.started_at, str(s.id), label)
            add("track_end", s.ended_at, str(s.id), label)
    for m in data.marks:
        path = _stage_path(data, m.stage_id)
        if m.kind.value == "interval" and m.stage_id is not None:
            title = " / ".join(path)
            add("stage_start", m.started_at, str(m.stage_id), title, path)
            add("stage_end", m.ended_at, str(m.stage_id), title, path)
        else:
            add("mark", m.started_at, str(m.id), m.label or m.comment, path or None)
    for p in pause_intervals:
        add("pause_start", p.start, None, None)
        add("pause_end", p.end, None, None)
    timeline.sort(key=lambda item: (item["at_ms"], rank[item["type"]]))

    duration = to_ms(i.ended_at) - origin if i.ended_at and origin is not None else None
    return {
        "schema_version": MANIFEST_VERSION,
        "clock": {"source": "server", "unit": "ms", "epoch": "unix_utc"},
        "interview": {
            "id": str(i.id),
            "title": i.title,
            "client": data.client_name,
            "project": data.project_name,
            "status": i.status.value if isinstance(i.status, InterviewStatus) else i.status,
            "opened_at_ms": to_ms(i.opened_at) if i.opened_at else None,
            "started_at_ms": origin,
            "ended_at_ms": to_ms(i.ended_at) if i.ended_at else None,
            "duration_ms": duration,
            "started_at": _iso(i.started_at),
            "ended_at": _iso(i.ended_at),
        },
        "device_profile": i.required_sources,
        "respondents": [
            {"device": r.device_key, "consent_at_ms": to_ms(r.consent_at), "consent_version": r.consent_version}
            for r in data.sessions
        ],
        "stages": [
            {
                "id": str(st.id),
                "parent_id": str(st.parent_id) if st.parent_id else None,
                "position": st.position,
                "title": st.title,
                "path": _stage_path(data, st.id),
            }
            for st in _ordered_stages(data)
        ],
        "tracks": tracks,
        "stage_timeline": stage_timeline,
        "pauses": pause_list,
        "marks": marks,
        "events": events,
        "timeline": timeline,
        "sync": _sync_summary(data, primary),
        "analysis": _analysis_section(data),
    }


def _analysis_section(data: ResultsData) -> dict[str, Any]:
    run = data.analysis
    return {
        "status": "done" if run else "not_run",
        "outputs_dir": "analysis/",
        "record_format": "jsonl",
        "assessment_file": "analysis/report.json",
        "time_base": "offset_ms от interview.started_at_ms",
        "run_id": str(run.id) if run else None,
        "generated_at": _iso(run.finished_at) if run else None,
        "files": [f["name"] for f in run.files or []] if run else [],
    }


def _sync_summary(data: ResultsData, primary: set[uuid.UUID]) -> dict[str, Any]:
    """Как совмещены основные дорожки со шкалой сервера и с какой ошибкой (RECORDING_AND_SYNC.md)."""
    local = [(s, sync_info(data, s)) for s in data.segments if s.id in primary and s.origin == "client_local"]
    aligned = [info for _, info in local if info["method"] == SyncMethod.AUDIO_XCORR.value]
    errors = [info["error_ms"] for info in aligned if info["error_ms"] is not None]
    drifts = [abs(info["drift_ppm"]) for info in aligned if info["drift_ppm"] is not None]
    method = (
        SyncMethod.AUDIO_XCORR if aligned else SyncMethod.CLIENT_CLOCK if local else SyncMethod.SERVER_CLOCK
    ).value
    return {
        "method": method,
        "estimated_error_ms": max(errors) if errors else None,
        "primary_tracks": sum(1 for s in data.segments if s.id in primary),
        "aligned_tracks": len(aligned),
        "max_abs_drift_ppm": max(drifts) if drifts else None,
    }


def manifest_json(data: ResultsData) -> str:
    return json.dumps(build_manifest(data), ensure_ascii=False, indent=2)


def marks_csv(data: ResultsData) -> str:
    origin = _origin_ms(data)
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(["id", "kind", "stage", "label", "comment", "start_ms", "end_ms", "offset_ms", "duration_ms"])
    for m in data.marks:
        start = to_ms(m.started_at)
        end = to_ms(m.ended_at) if m.ended_at else None
        writer.writerow(
            [
                str(m.id),
                m.kind.value,
                _stage_title(data, m.stage_id) or "",
                m.label or "",
                m.comment or "",
                start,
                end if end is not None else "",
                _offset(m.started_at, origin) if origin is not None else "",
                end - start if end is not None else "",
            ]
        )
    return "﻿" + out.getvalue()  # BOM: Excel открывает UTF-8 корректно


def build_archive(data: ResultsData, storage: StorageBackend) -> Path:
    """Собирает ZIP со всеми файлами дорожек, manifest.json и marks.csv (P1). Видео уже сжато — без сжатия, быстро.

    Блокирующая функция: вызывать через asyncio.to_thread. Временный файл удаляет вызывающий.
    """
    tmp = tempfile.NamedTemporaryFile(prefix="interview-", suffix=".zip", delete=False)
    tmp.close()
    try:
        with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
            files = [
                (seg.storage_key, file_name(seg, data.number(seg)))
                for seg in data.segments
                if seg.storage_key and _has_file(seg)
            ]
            if data.analysis is not None:
                files.extend((item["key"], f"analysis/{item['name']}") for item in data.analysis.files or [])
            for key, name in files:
                try:
                    with storage.open(key) as source, archive.open(name, "w", force_zip64=True) as out:
                        shutil.copyfileobj(source, out, length=1024 * 1024)
                except FileNotFoundError:
                    continue
            archive.writestr("manifest.json", manifest_json(data))
            archive.writestr("marks.csv", marks_csv(data))
    except BaseException:
        Path(tmp.name).unlink(missing_ok=True)
        raise
    return Path(tmp.name)
