"""durable cleanup of temporary recording chunks

Revision ID: 0005
Revises: 0004
"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("local_recordings", sa.Column("chunks_cleaned_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index(
        "ix_local_recordings_pending_cleanup",
        "local_recordings",
        ["completed_at"],
        postgresql_where=sa.text("chunks_cleaned_at IS NULL AND status IN ('ready', 'incomplete', 'failed')"),
    )


def downgrade() -> None:
    op.drop_index("ix_local_recordings_pending_cleanup", table_name="local_recordings")
    op.drop_column("local_recordings", "chunks_cleaned_at")
