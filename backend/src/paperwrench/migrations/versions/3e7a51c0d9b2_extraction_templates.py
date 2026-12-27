"""Store private, versioned extraction templates."""

import sqlalchemy as sa
from alembic import op

revision = "3e7a51c0d9b2"
down_revision = "8dbbc920eb54"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "extraction_templates",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("operation_json", sa.Text(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("owner_id", "name", name="extraction_owner_name"),
    )
    op.create_index("ix_extraction_templates_owner_id", "extraction_templates", ["owner_id"])


def downgrade() -> None:
    op.drop_table("extraction_templates")
