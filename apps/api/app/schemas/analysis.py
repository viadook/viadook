import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.models.enums import AnalysisStatus
from app.schemas.common import ApiModel


class AnalysisStartIn(BaseModel):
    # Исследователь отвечает за согласие респондента: без отметки анализ не запускается (в согласии пока только запись)
    confirm_consent: bool = Field(description="Подтверждаю, что респондент согласился на анализ записи.")
    transcript: bool = True
    face: bool = True


class AnalysisCapabilities(ApiModel):
    """Что умеет этот сервер: чего нет, из того будет пропущено, но анализ по остальному пройдёт."""

    ffmpeg: bool
    transcript: bool
    face: bool


class ModuleOut(ApiModel):
    key: Literal["audio", "transcript", "screen", "face"]
    state: Literal["used", "skipped", "failed"]
    reason: str | None = None
    detail: str | None = None


class AnalysisRunOut(ApiModel):
    id: uuid.UUID
    status: AnalysisStatus
    phase: str | None
    progress: float
    error_code: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    modules: list[ModuleOut] | None
    pipeline_version: str | None


class AnalysisOut(BaseModel):
    capabilities: AnalysisCapabilities
    can_start: bool = Field(description="Интервью завершено, есть записанные дорожки, и анализ сейчас не идёт.")
    cannot_start_reason: str | None = Field(description="Код причины, если запускать нельзя.")
    run: AnalysisRunOut | None = Field(description="Последний запуск (любой статус).")
    report_run_id: uuid.UUID | None = Field(description="Запуск, чей отчёт показывается: последний завершённый.")


class VoiceSignalOut(ApiModel):
    track_id: str
    offset_ms: int
    end_offset_ms: int
    speech_active: float
    rms_db: float | None = None
    f0_hz: float | None = None
