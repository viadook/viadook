"""Запуски анализа записей интервью (docs/architecture/ANALYSIS_FORMAT.md, §6)."""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, DateTime, Float, ForeignKey, ForeignKeyConstraint, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_col, pk, str_enum
from app.models.enums import AnalysisStatus


class AnalysisRun(Base):
    """Один запуск анализа. Результаты — файлы в хранилище (`interviews/<id>/analysis/<запуск>/`); запись в БД хранит
    ход работы и ссылки. Повторный запуск создаёт новую запись, показывается последняя завершённая. Жёсткого удаления
    нет: администратор архивирует (`archived_at`), и результаты исчезают из показа и архива."""

    __tablename__ = "analysis_runs"
    __table_args__ = (
        ForeignKeyConstraint(["workspace_id", "interview_id"], ["interviews.workspace_id", "interviews.id"]),
    )
    id: Mapped[uuid.UUID] = pk()
    workspace_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    interview_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    status: Mapped[AnalysisStatus] = mapped_column(str_enum(AnalysisStatus), default=AnalysisStatus.QUEUED, index=True)
    processor_event_id: Mapped[int] = mapped_column(BigInteger, default=0)
    phase: Mapped[str | None] = mapped_column(String(24))  # audio | transcript | screen | face | done
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    options: Mapped[dict[str, Any]] = mapped_column(JSON)  # язык, расшифровка, лицо
    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    # Исследователь подтвердил, что у респондента есть согласие на анализ (в самом согласии пока только запись)
    consent_confirmed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error_code: Mapped[str | None] = mapped_column(String(64))
    error_detail: Mapped[str | None] = mapped_column(Text)
    modules: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON)  # что отработало, что пропущено и почему
    files: Mapped[list[dict[str, Any]] | None] = mapped_column(JSON)  # [{name, key, size_bytes}]
    pipeline_version: Mapped[str | None] = mapped_column(String(16))
    created_at: Mapped[datetime] = created_col()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
