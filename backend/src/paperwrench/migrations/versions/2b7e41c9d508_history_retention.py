"""Let each owner choose how long the history is kept.

Revision ID: 2b7e41c9d508
Revises: 1f6b8d20a4c7
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "2b7e41c9d508"
down_revision: str | None = "1f6b8d20a4c7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "history_retention",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("days", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("owner_id", name=op.f("pk_history_retention")),
    )


def downgrade() -> None:
    op.drop_table("history_retention")
