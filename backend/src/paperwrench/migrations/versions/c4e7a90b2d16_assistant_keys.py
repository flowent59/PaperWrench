"""Personal keys for assistants, and the log of what they called."""

import sqlalchemy as sa
from alembic import op

from paperwrench.db.base import UtcDateTime

revision = "c4e7a90b2d16"
down_revision = "b83d15f0c7e9"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "assistant_keys",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("key_hash", sa.String(64), nullable=False),
        sa.Column("reads_text", sa.Boolean(), nullable=False),
        sa.Column("created_at", UtcDateTime(), nullable=False),
        sa.Column("last_used_at", UtcDateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assistant_keys")),
        sa.UniqueConstraint("key_hash", name=op.f("uq_assistant_keys_key_hash")),
    )
    op.create_index(op.f("ix_assistant_keys_owner_id"), "assistant_keys", ["owner_id"])
    op.create_table(
        "assistant_calls",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("key_name", sa.String(60), nullable=False),
        sa.Column("tool", sa.String(64), nullable=False),
        sa.Column("documents", sa.Integer(), nullable=False),
        sa.Column("succeeded", sa.Boolean(), nullable=False),
        sa.Column("called_at", UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_assistant_calls")),
    )
    op.create_index(op.f("ix_assistant_calls_owner_id"), "assistant_calls", ["owner_id"])


def downgrade() -> None:
    op.drop_table("assistant_calls")
    op.drop_table("assistant_keys")
