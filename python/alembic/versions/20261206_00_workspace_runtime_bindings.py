"""Persist workspace model profiles and optional plugin selections."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261206_00"
down_revision = "20261111_00"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("workspaces")}
    with op.batch_alter_table("workspaces") as batch_op:
        if "llm_profile_id" not in columns:
            batch_op.add_column(sa.Column("llm_profile_id", sa.String(100), nullable=True))
        if "plugin_preset" not in columns:
            batch_op.add_column(sa.Column("plugin_preset", sa.JSON(none_as_null=True), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("workspaces") as batch_op:
        batch_op.drop_column("plugin_preset")
        batch_op.drop_column("llm_profile_id")
