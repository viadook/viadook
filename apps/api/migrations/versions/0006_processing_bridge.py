"""Frozen processing submission outbox and replay cursor.

Revision ID: 0006
Revises: 0005
"""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("analysis_runs", sa.Column("processor_event_id", sa.BigInteger(), server_default="0", nullable=False))
    op.create_table(
        "processing_submissions",
        sa.Column("run_id", sa.Uuid(), sa.ForeignKey("analysis_runs.id"), primary_key=True),
        sa.Column("bundle", sa.JSON(), nullable=False),
        sa.Column("request", sa.JSON(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("retry_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True)),
        sa.Column("last_error", sa.Text()),
    )
    op.create_index(
        "ix_processing_submissions_pending",
        "processing_submissions",
        ["retry_at"],
        postgresql_where=sa.text("submitted_at IS NULL"),
    )
    op.create_table(
        "processing_cursors",
        sa.Column("name", sa.String(64), primary_key=True),
        sa.Column("event_id", sa.BigInteger(), nullable=False, server_default="0"),
    )
    op.execute("INSERT INTO processing_cursors (name, event_id) VALUES ('events', 0)")
    # Задания старого воркера не имеют зафиксированного входа: автоматически запускать их повторно нельзя.
    op.execute(
        "UPDATE analysis_runs SET status='failed', error_code='processing_migration_required', "
        "finished_at=now() WHERE status IN ('queued', 'running')"
    )


def downgrade() -> None:
    op.drop_table("processing_cursors")
    op.drop_table("processing_submissions")
    op.drop_column("analysis_runs", "processor_event_id")
