"""Link a job to the one whose failed documents it takes again.

Revision ID: 1f6b8d20a4c7
Revises: 6ac2f1d87e35
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "1f6b8d20a4c7"
down_revision: str | None = "6ac2f1d87e35"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("retry_of_job_id", sa.Integer(), nullable=True))
    op.create_index("ix_jobs_retry_of_job_id", "jobs", ["retry_of_job_id"])


def downgrade() -> None:
    op.drop_index("ix_jobs_retry_of_job_id", table_name="jobs")
    op.drop_column("jobs", "retry_of_job_id")
