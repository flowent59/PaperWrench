"""Remember which documents, at which revision, a CSV export contained."""

import sqlalchemy as sa
from alembic import op

revision = "6ac2f1d87e35"
down_revision = "5d90be17c4a3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "csv_exports",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("columns_json", sa.Text(), nullable=False),
        sa.Column("document_count", sa.Integer(), nullable=False),
    )
    op.create_index("ix_csv_exports_owner_id", "csv_exports", ["owner_id"])
    op.create_index("ix_csv_exports_expires_at", "csv_exports", ["expires_at"])
    op.create_table(
        "csv_export_documents",
        sa.Column(
            "export_id", sa.String(32),
            sa.ForeignKey("csv_exports.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column("document_id", sa.Integer(), primary_key=True),
        sa.Column("revision", sa.String(64), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("csv_export_documents")
    op.drop_table("csv_exports")
