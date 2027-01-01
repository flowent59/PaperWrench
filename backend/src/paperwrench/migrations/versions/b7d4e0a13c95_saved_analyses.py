"""Saved charts, boards and yearly statements, and what to watch in amounts and dates."""

import sqlalchemy as sa
from alembic import op

from paperwrench.db.base import UtcDateTime

revision = "b7d4e0a13c95"
down_revision = "5a7e2c9d41f0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_analyses",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("definition_json", sa.Text(), nullable=False),
        sa.Column("created_at", UtcDateTime(), nullable=False),
        sa.Column("updated_at", UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_saved_analyses")),
        sa.UniqueConstraint("owner_id", "kind", "name", name="saved_analysis_owner_kind_name"),
    )
    op.create_table(
        "watch_preferences",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("settings_json", sa.Text(), nullable=False),
        sa.PrimaryKeyConstraint("owner_id", name=op.f("pk_watch_preferences")),
    )
    op.create_table(
        "dismissed_signals",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("created_at", UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("owner_id", "fingerprint", name=op.f("pk_dismissed_signals")),
    )


def downgrade() -> None:
    op.drop_table("dismissed_signals")
    op.drop_table("watch_preferences")
    op.drop_table("saved_analyses")
