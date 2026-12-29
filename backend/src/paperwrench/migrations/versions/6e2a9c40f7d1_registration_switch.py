"""Let an administrator close account creation (ADR-0033).

Revision ID: 6e2a9c40f7d1
Revises: 4c8d1f6a27b3
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "6e2a9c40f7d1"
down_revision: str | None = "4c8d1f6a27b3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "settings",
        sa.Column("registration_open", sa.Boolean(), nullable=False, server_default="1"),
    )


def downgrade() -> None:
    op.drop_column("settings", "registration_open")
