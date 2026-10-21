"""local recordings: chunked upload from the participant device

Revision ID: 0003
Revises: 0002
"""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Нумерация сегментов теперь отдельная для каждого источника записи (сервер / устройство)
    op.drop_constraint("uq_recording_segments_interview_id", "recording_segments", type_="unique")
    op.create_unique_constraint(
        op.f("uq_recording_segments_interview_id"),
        "recording_segments",
        ["interview_id", "device_key", "role", "source", "origin", "segment_no"],
    )
    op.create_table(
        "local_recordings",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("interview_id", sa.Uuid(), nullable=False),
        sa.Column("segment_id", sa.Uuid(), nullable=False),
        sa.Column("respondent_session_id", sa.Uuid(), nullable=True),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=False),
        sa.Column("mime_type", sa.String(length=100), nullable=False),
        sa.Column("has_sync_audio", sa.Boolean(), nullable=False),
        sa.Column("client_started_ms", sa.Float(), nullable=False),
        sa.Column("clock_offset_ms", sa.Float(), nullable=True),
        sa.Column("clock_rtt_ms", sa.Float(), nullable=True),
        sa.Column("chunk_count", sa.Integer(), nullable=True),
        sa.Column("received_chunks", sa.Integer(), nullable=False),
        sa.Column("received_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=True),
        sa.Column("sync_method", sa.String(length=24), nullable=True),
        sa.Column("sync_offset_ms", sa.Float(), nullable=True),
        sa.Column("sync_drift_ppm", sa.Float(), nullable=True),
        sa.Column("sync_error_ms", sa.Float(), nullable=True),
        sa.Column("sync_confidence", sa.Float(), nullable=True),
        sa.Column("sync_details", sa.JSON(), nullable=True),
        sa.Column("sync_attempts", sa.Integer(), nullable=False),
        sa.Column("sync_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["workspace_id", "interview_id"],
            ["interviews.workspace_id", "interviews.id"],
            name=op.f("fk_local_recordings_workspace_id_interviews"),
        ),
        sa.ForeignKeyConstraint(
            ["segment_id"], ["recording_segments.id"], name=op.f("fk_local_recordings_segment_id_recording_segments")
        ),
        sa.ForeignKeyConstraint(
            ["respondent_session_id"],
            ["respondent_sessions.id"],
            name=op.f("fk_local_recordings_respondent_session_id_respondent_sessions"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_local_recordings_user_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_local_recordings")),
        sa.UniqueConstraint("segment_id", name=op.f("uq_local_recordings_segment_id")),
    )
    op.create_index(op.f("ix_local_recordings_interview_id"), "local_recordings", ["interview_id"], unique=False)
    op.create_table(
        "local_recording_chunks",
        sa.Column("recording_id", sa.Uuid(), nullable=False),
        sa.Column("idx", sa.Integer(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["recording_id"],
            ["local_recordings.id"],
            name=op.f("fk_local_recording_chunks_recording_id_local_recordings"),
        ),
        sa.PrimaryKeyConstraint("recording_id", "idx", name=op.f("pk_local_recording_chunks")),
    )


def downgrade() -> None:
    op.drop_table("local_recording_chunks")
    op.drop_table("local_recordings")
    op.drop_constraint("uq_recording_segments_interview_id", "recording_segments", type_="unique")
    op.create_unique_constraint(
        op.f("uq_recording_segments_interview_id"),
        "recording_segments",
        ["interview_id", "device_key", "role", "source", "segment_no"],
    )
