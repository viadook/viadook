"""Processing protocol v1. Contains no application/database dependencies."""

from datetime import datetime
from typing import Any, Literal, Self
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ObjectRef(Contract):
    bucket: str = Field(min_length=1, max_length=255)
    key: str = Field(min_length=1, max_length=2048)
    size_bytes: int = Field(ge=0)
    sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")

    @field_validator("key")
    @classmethod
    def safe_key(cls, value: str) -> str:
        if value.startswith("/") or "\\" in value or any(p in {".", "..", ""} for p in value.split("/")):
            raise ValueError("object key must be a relative canonical path")
        return value


class InputTrack(Contract):
    track_id: str = Field(min_length=1, max_length=255)
    object: ObjectRef


class InputBundle(Contract):
    schema_version: Literal[1] = 1
    manifest: dict[str, Any]
    tracks: list[InputTrack]
    analysis_consent: bool

    @model_validator(mode="after")
    def unique_tracks(self) -> Self:
        if len({t.track_id for t in self.tracks}) != len(self.tracks):
            raise ValueError("duplicate track ids")
        return self


class JobRequest(Contract):
    schema_version: Literal[1] = 1
    job_id: UUID
    workspace_id: UUID
    interview_id: UUID
    input: ObjectRef
    output_prefix: str = Field(min_length=1, max_length=1500)
    engine: Literal["experimental-v1"] = "experimental-v1"
    parameters: dict[str, Any] = Field(default_factory=dict)
    requested_at: AwareDatetime

    @model_validator(mode="after")
    def validate_input(self) -> Self:
        if self.input.sha256 is None:
            raise ValueError("input bundle requires sha256")
        ObjectRef.safe_key(self.output_prefix)
        return self

    @field_validator("requested_at")
    @classmethod
    def utc(cls, value: datetime) -> datetime:
        offset = value.utcoffset()
        if offset is None or offset.total_seconds() != 0:
            raise ValueError("requested_at must use UTC")
        return value


class ResultFile(Contract):
    name: str
    key: str
    size_bytes: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class JobSnapshot(Contract):
    schema_version: Literal[1] = 1
    job_id: UUID
    workspace_id: UUID
    interview_id: UUID
    status: Literal["queued", "running", "done", "failed"]
    phase: str | None = Field(default=None, max_length=24)
    progress: float = Field(default=0, ge=0, le=1)
    attempts: int = Field(default=0, ge=0)
    error_code: str | None = Field(default=None, max_length=64)
    error_detail: str | None = None
    modules: list[dict[str, Any]] = Field(default_factory=list)
    files: list[ResultFile] = Field(default_factory=list)
    pipeline_version: str | None = Field(default=None, max_length=16)
    created_at: AwareDatetime
    started_at: AwareDatetime | None = None
    finished_at: AwareDatetime | None = None


class JobEvent(Contract):
    id: int = Field(gt=0)
    job: JobSnapshot
