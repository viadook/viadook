"""client team and forced password change

Revision ID: 0002
Revises: 0001
"""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("must_change_password", sa.Boolean(), server_default="false", nullable=False))
    op.create_table(
        "client_members",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), nullable=False),
        sa.Column("client_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "client_id"],
            ["clients.workspace_id", "clients.id"],
            name=op.f("fk_client_members_workspace_id_clients"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], name=op.f("fk_client_members_user_id_users")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_client_members")),
        sa.UniqueConstraint("client_id", "user_id", name=op.f("uq_client_members_client_id")),
    )
    op.create_index(op.f("ix_client_members_workspace_id"), "client_members", ["workspace_id"], unique=False)
    op.create_index(op.f("ix_client_members_client_id"), "client_members", ["client_id"], unique=False)
    op.create_index(op.f("ix_client_members_user_id"), "client_members", ["user_id"], unique=False)
    # Было: все видят всё. Чтобы существующие данные не пропали из вида, каждому интервьюеру
    # даём доступ ко всем клиентам его пространства; администратор видит всех и так.
    op.execute(
        """
        INSERT INTO client_members (id, workspace_id, client_id, user_id, created_at)
        SELECT gen_random_uuid(), c.workspace_id, c.id, m.user_id, now()
        FROM clients c
        JOIN memberships m ON m.workspace_id = c.workspace_id
        WHERE m.role = 'researcher' AND m.removed_at IS NULL
        """
    )


def downgrade() -> None:
    op.drop_table("client_members")
    op.drop_column("users", "must_change_password")
