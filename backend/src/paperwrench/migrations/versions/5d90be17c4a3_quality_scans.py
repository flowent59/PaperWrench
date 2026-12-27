"""Store resumable scans, duplicate reviews and periodic expectations."""

import sqlalchemy as sa
from alembic import op

revision = "5d90be17c4a3"
down_revision = "3e7a51c0d9b2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "quality_scans",
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("target_id", sa.Integer(), nullable=False),
        sa.Column("definition_json", sa.Text(), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("next_page", sa.Integer(), nullable=False),
        sa.Column("matched", sa.Integer(), nullable=True),
        sa.Column("evaluated", sa.Integer(), nullable=False),
        sa.Column("entry_count", sa.Integer(), nullable=False),
        sa.Column("error_code", sa.String(80), nullable=True),
        sa.Column("summary_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("owner_id", "kind", "target_id", name="scan_owner_target"),
    )
    op.create_index("ix_quality_scans_expires_at", "quality_scans", ["expires_at"])
    op.create_table(
        "quality_scan_entries",
        sa.Column(
            "scan_id", sa.String(32),
            sa.ForeignKey("quality_scans.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column("bucket", sa.String(32), primary_key=True),
        sa.Column("document_id", sa.Integer(), primary_key=True),
        sa.Column("key", sa.String(64), nullable=False),
        sa.Column("tag", sa.String(64), nullable=False),
        sa.Column("payload_json", sa.Text(), nullable=True),
    )
    op.create_index("ix_scan_entries_key", "quality_scan_entries", ["scan_id", "bucket", "key"])
    op.create_table(
        "duplicate_groups",
        sa.Column(
            "scan_id", sa.String(32),
            sa.ForeignKey("quality_scans.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column("group_key", sa.String(64), primary_key=True),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("values_fingerprint", sa.String(64), nullable=False),
    )
    op.create_table(
        "duplicate_reviews",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("criteria_fingerprint", sa.String(64), nullable=False),
        sa.Column("group_key", sa.String(64), nullable=False),
        sa.Column("values_fingerprint", sa.String(64), nullable=False),
        sa.Column("decision", sa.String(16), nullable=False),
        sa.Column("reference_document_id", sa.Integer(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint(
            "owner_id", "criteria_fingerprint", "group_key", name="duplicate_review_identity"
        ),
    )
    op.create_table(
        "document_expectations",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("definition_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("owner_id", "name", name="expectation_owner_name"),
    )
    op.create_table(
        "expectation_exceptions",
        sa.Column(
            "expectation_id", sa.Integer(),
            sa.ForeignKey("document_expectations.id", ondelete="CASCADE"), primary_key=True,
        ),
        sa.Column("group_key", sa.String(255), primary_key=True),
        sa.Column("period", sa.String(10), primary_key=True),
        sa.Column("reason", sa.Text(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("expectation_exceptions")
    op.drop_table("document_expectations")
    op.drop_table("duplicate_reviews")
    op.drop_table("duplicate_groups")
    op.drop_table("quality_scan_entries")
    op.drop_table("quality_scans")
