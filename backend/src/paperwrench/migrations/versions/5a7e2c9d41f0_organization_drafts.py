"""Keep the organization a person is preparing, and the AI provider chosen on screen."""

import sqlalchemy as sa
from alembic import op

from paperwrench.db.base import UtcDateTime

revision = "5a7e2c9d41f0"
down_revision = "9e14b7d3c2a6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "organization_drafts",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("data_json", sa.Text(), nullable=False),
        sa.Column("updated_at", UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("owner_id", name=op.f("pk_organization_drafts")),
    )
    op.create_table(
        "ai_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("model", sa.String(200), nullable=False),
        sa.Column("encrypted_key", sa.Text(), nullable=True),
        sa.Column("daily_documents", sa.Integer(), nullable=False),
        sa.Column("timeout", sa.Integer(), nullable=False),
        sa.CheckConstraint("id = 1", name=op.f("ck_ai_settings_singleton")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_settings")),
    )


def downgrade() -> None:
    op.drop_table("ai_settings")
    op.drop_table("organization_drafts")
