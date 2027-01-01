"""Keep what the AI proposed for each document, so that reading can stop and resume."""

import sqlalchemy as sa
from alembic import op

from paperwrench.db.base import UtcDateTime

revision = "b83d15f0c7e9"
down_revision = "b7d4e0a13c95"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "filings",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("round_id", sa.String(32), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("request_json", sa.Text(), nullable=False),
        sa.Column("updated_at", UtcDateTime(), nullable=False),
        sa.PrimaryKeyConstraint("owner_id", name=op.f("pk_filings")),
    )
    op.create_table(
        "filing_documents",
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("document_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("error_code", sa.String(64), nullable=True),
        sa.Column("proposal_json", sa.Text(), nullable=True),
        sa.Column("choice_json", sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(
            ["owner_id"], ["filings.owner_id"],
            name=op.f("fk_filing_documents_owner_id_filings"), ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("owner_id", "document_id", name=op.f("pk_filing_documents")),
    )


def downgrade() -> None:
    op.drop_table("filing_documents")
    op.drop_table("filings")
