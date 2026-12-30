"""Turn saved filter sets into collections that fill themselves."""

import json
from datetime import UTC
from datetime import datetime

import sqlalchemy as sa
from alembic import op

revision = "9e14b7d3c2a6"
down_revision = "4c8d1f6a27b3"
branch_labels = None
depends_on = None


def _free_name(name: str, taken: set[str]) -> str:
    candidate, number = name, 2
    while candidate in taken:
        suffix = f" ({number})"
        candidate, number = name[: 255 - len(suffix)] + suffix, number + 1
    return candidate


def upgrade() -> None:
    connection = op.get_bind()
    now = datetime.now(UTC).replace(tzinfo=None).isoformat(sep=" ")
    taken: dict[int, set[str]] = {}
    for owner_id, name in connection.execute(
        sa.text("SELECT owner_id, name FROM collections WHERE owner_id IS NOT NULL")
    ):
        taken.setdefault(owner_id, set()).add(name)
    for row in connection.execute(
        sa.text(
            "SELECT owner_id, name, description, definition_json FROM saved_filter_sets ORDER BY id"
        )
    ).all():
        names = taken.setdefault(row.owner_id, set())
        name = _free_name(row.name, names)
        names.add(name)
        connection.execute(
            sa.text(
                "INSERT INTO collections "
                "(owner_id, name, description, kind, filterset_json, created_at, updated_at) "
                "VALUES (:owner_id, :name, :description, 'dynamic', :filters, :now, :now)"
            ),
            {
                "owner_id": row.owner_id,
                "name": name,
                "description": row.description or None,
                "filters": json.dumps(json.loads(row.definition_json)["filters"]),
                "now": now,
            },
        )
    op.drop_table("saved_filter_sets")


def downgrade() -> None:
    # The collections stay: they may have been edited since.
    op.create_table(
        "saved_filter_sets",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("definition_json", sa.Text(), nullable=False),
        sa.UniqueConstraint("owner_id", "name", name="saved_filter_owner_name"),
    )
    op.create_index("ix_saved_filter_sets_owner_id", "saved_filter_sets", ["owner_id"])
