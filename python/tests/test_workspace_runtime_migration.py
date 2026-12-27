"""Regression coverage for historical workspace runtime schema upgrades."""
from __future__ import annotations

import migration_bootstrap
from alembic import command
from alembic.script import ScriptDirectory
from database.repository import DatabaseRepository
from sqlalchemy import create_engine, inspect, text


def test_workspace_runtime_upgrade_preserves_legacy_rows_and_is_reversible(tmp_path, monkeypatch):
    database = tmp_path / "workspace-runtime.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{database.as_posix()}")
    cfg = migration_bootstrap.load_alembic_config()
    scripts = ScriptDirectory.from_config(cfg)

    heads = scripts.get_heads()
    assert len(heads) == 1
    ancestors = {revision.revision for revision in scripts.iterate_revisions(heads[0], "base")}
    assert "20261206_00" in ancestors

    command.upgrade(cfg, "20261111_00")
    engine = create_engine(str(cfg.get_main_option("sqlalchemy.url")))
    try:
        # The baseline imports current metadata, so remove these columns to
        # represent a database that genuinely predates the workspace migration.
        with engine.begin() as connection:
            columns = {column["name"] for column in inspect(connection).get_columns("workspaces")}
            assert {"llm_profile_id", "plugin_preset"} <= columns
            connection.exec_driver_sql("ALTER TABLE workspaces DROP COLUMN plugin_preset")
            connection.exec_driver_sql("ALTER TABLE workspaces DROP COLUMN llm_profile_id")
            columns = {column["name"] for column in inspect(connection).get_columns("workspaces")}
            assert "llm_profile_id" not in columns
            assert "plugin_preset" not in columns
            connection.execute(
                text("""
                    INSERT INTO workspaces (
                        id, name, description, companion_profile_id, memory_scope,
                        context, context_revision, created_at, updated_at
                    ) VALUES (
                        :id, :name, :description, :companion_profile_id, :memory_scope,
                        :context, :context_revision, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                    )
                """),
                {
                    "id": "legacy-workspace",
                    "name": "Legacy workspace",
                    "description": "Preserve this row",
                    "companion_profile_id": "default",
                    "memory_scope": "workspace",
                    "context": '{"legacy":"kept"}',
                    "context_revision": 3,
                },
            )

        command.upgrade(cfg, "head")
        columns = {column["name"]: column for column in inspect(engine).get_columns("workspaces")}
        assert columns["llm_profile_id"]["nullable"] is True
        assert str(columns["llm_profile_id"]["type"]) == "VARCHAR(100)"
        assert columns["plugin_preset"]["nullable"] is True
        assert str(columns["plugin_preset"]["type"]) == "JSON"

        repository = DatabaseRepository(database)
        try:
            legacy = next(item for item in repository.list_workspaces() if item["id"] == "legacy-workspace")
            assert legacy["name"] == "Legacy workspace"
            assert legacy["description"] == "Preserve this row"
            assert legacy["context"] == {"legacy": "kept"}
            assert legacy["contextRevision"] == 3
            assert legacy["llm_profile_id"] is None
            assert legacy["plugin_preset"] is None
            updated = repository.update_workspace(
                "legacy-workspace",
                {"llm_profile_id": "profile-legacy", "plugin_preset": ["plugin-a", "plugin-b"]},
            )
            assert updated["llm_profile_id"] == "profile-legacy"
            assert updated["plugin_preset"] == ["plugin-a", "plugin-b"]
        finally:
            repository.close()

        # A second head upgrade is a no-op and must leave the stored bindings intact.
        command.upgrade(cfg, "head")
        with engine.connect() as connection:
            row = connection.execute(
                text("SELECT name, llm_profile_id, plugin_preset FROM workspaces WHERE id=:id"),
                {"id": "legacy-workspace"},
            ).one()
            assert row == ("Legacy workspace", "profile-legacy", '["plugin-a", "plugin-b"]')

        command.downgrade(cfg, "20261111_00")
        columns = {column["name"] for column in inspect(engine).get_columns("workspaces")}
        assert "llm_profile_id" not in columns
        assert "plugin_preset" not in columns
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT name, description, context, context_revision FROM workspaces WHERE id=:id"),
                {"id": "legacy-workspace"},
            ).one() == ("Legacy workspace", "Preserve this row", '{"legacy":"kept"}', 3)

        command.upgrade(cfg, "head")
        repository = DatabaseRepository(database)
        try:
            legacy = next(item for item in repository.list_workspaces() if item["id"] == "legacy-workspace")
            assert legacy["name"] == "Legacy workspace"
            assert legacy["llm_profile_id"] is None
            assert legacy["plugin_preset"] is None
        finally:
            repository.close()
    finally:
        engine.dispose()
