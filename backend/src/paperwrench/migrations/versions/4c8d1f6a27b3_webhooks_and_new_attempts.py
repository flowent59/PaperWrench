"""Try failed readings again, run a rule from a secret address, notify its owner.

Revision ID: 4c8d1f6a27b3
Revises: 2b7e41c9d508
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "4c8d1f6a27b3"
down_revision: str | None = "2b7e41c9d508"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("rule_schedules") as batch:
        batch.alter_column("next_run_at", existing_type=sa.DateTime(), nullable=True)
        batch.add_column(sa.Column("trigger_hash", sa.String(64), nullable=True))
        batch.add_column(sa.Column("trigger_created_at", sa.DateTime(), nullable=True))
        batch.create_unique_constraint(op.f("uq_rule_schedules_trigger_hash"), ["trigger_hash"])
    op.add_column("schedule_runs", sa.Column("document_id", sa.Integer(), nullable=True))
    op.add_column(
        "schedule_runs", sa.Column("attempts", sa.Integer(), nullable=False, server_default="1")
    )
    op.add_column("schedule_runs", sa.Column("retry_at", sa.DateTime(), nullable=True))
    op.create_table(
        "notification_settings",
        sa.Column("owner_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("encrypted_url", sa.Text(), nullable=False),
        sa.Column("host", sa.String(255), nullable=False),
        sa.Column("on_finished", sa.Boolean(), nullable=False),
        sa.Column("on_failed", sa.Boolean(), nullable=False),
        sa.Column("on_approval", sa.Boolean(), nullable=False),
        sa.Column("last_sent_at", sa.DateTime(), nullable=True),
        sa.Column("last_error", sa.String(80), nullable=True),
        sa.PrimaryKeyConstraint("owner_id", name=op.f("pk_notification_settings")),
    )
    op.create_table(
        "notification_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("event", sa.String(40), nullable=False),
        sa.Column("data_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_notification_events")),
    )
    op.create_index("ix_notification_events_owner_id", "notification_events", ["owner_id"])
    op.create_index(
        "ix_notification_events_next_attempt_at", "notification_events", ["next_attempt_at"]
    )


def downgrade() -> None:
    op.drop_table("notification_events")
    op.drop_table("notification_settings")
    # The previous version only reads daily and weekly schedules, and calendar runs.
    op.execute("DELETE FROM schedule_runs WHERE document_id IS NOT NULL AND job_id IS NULL")
    op.execute(
        "UPDATE schedule_runs SET status = 'interrupted', finished_at = started_at "
        "WHERE status IN ('queued', 'retrying')"
    )
    op.execute(
        "DELETE FROM rule_schedules WHERE next_run_at IS NULL "
        "OR json_extract(recurrence_json, '$.frequency') NOT IN ('daily', 'weekly')"
    )
    op.execute(
        "UPDATE rule_schedules "
        "SET recurrence_json = json_remove(recurrence_json, '$.monthday')"
    )
    op.drop_column("schedule_runs", "retry_at")
    op.drop_column("schedule_runs", "attempts")
    op.drop_column("schedule_runs", "document_id")
    with op.batch_alter_table("rule_schedules") as batch:
        batch.drop_constraint(op.f("uq_rule_schedules_trigger_hash"), type_="unique")
        batch.drop_column("trigger_created_at")
        batch.drop_column("trigger_hash")
        batch.alter_column("next_run_at", existing_type=sa.DateTime(), nullable=False)
