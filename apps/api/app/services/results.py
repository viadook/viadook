"""Результаты интервью: список файлов, manifest.json, marks.csv (RECORDING_AND_SYNC.md §5, BR-27)."""

import csv
import io
import json
import tempfile
import uuid
import zipfile
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path, PurePosixPath
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.clock import to_ms
from app.core.errors import NotFoundError
from app.deps import Principal
from app.models import (
    Client,
    Interview,
    InterviewEvent,
    InterviewStage,
    Mark,
    Project,
    RecordingSegment,
    RespondentSession,
)
from app.models.enums import EventType, InterviewStatus, SegmentStatus
from app.schemas.results import PauseInterval, ResultFileOut, ResultsOut
from app.services.access import ensure_interview_visible
from app.storage.base import StorageBackend

MANIFEST_VERSION = 2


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
    project = await db.get(Project, interview.project_id)
    client = await db.get(Client, project.client_id) if project else None
    ws = principal.workspace_id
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
    return ResultsData(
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
    counters: dict[tuple[str, str, str], int] = {}
    numbers: dict[uuid.UUID, int] = {}
    for seg in sorted(segments, key=lambda s: (s.role, s.device_key, s.source.value, s.segment_no)):
        if _is_hidden(seg):
            continue
        key = (seg.role, seg.device_key, seg.source.value)
        counters[key] = counters.get(key, 0) + 1
        numbers[seg.id] = counters[key]
    return numbers


def file_name(seg: RecordingSegment, number: int | None = None) -> str:
    ext = PurePosixPath(seg.storage_key).suffix if seg.storage_key else ""
    return f"{seg.role}-{seg.device_key}-{seg.source.value}-{number or seg.segment_no}{ext}"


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


def build_results(data: ResultsData) -> ResultsOut:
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
        "sync": {"method": "server_clock", "beeps": [], "estimated_error_ms": None},
        "analysis": {
            "status": "not_run",
            "outputs_dir": "analysis/",
            "record_format": "jsonl",
            "time_base": "offset_ms от interview.started_at_ms",
        },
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
    with zipfile.ZipFile(tmp.name, "w", zipfile.ZIP_STORED, allowZip64=True) as archive:
        for seg in data.segments:
            path = storage.local_path(seg.storage_key) if seg.storage_key and _has_file(seg) else None
            if path is not None:
                archive.write(path, arcname=file_name(seg, data.number(seg)))
        archive.writestr("manifest.json", manifest_json(data))
        archive.writestr("marks.csv", marks_csv(data))
    return Path(tmp.name)
