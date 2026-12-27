"""Workspace metadata and revisioned context persistence."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from .models import ChatSession, Companion, Workspace
from .repository_common import _isoformat_or_none
from .repository_errors import DatabaseError, NotFoundError


class ContextRevisionConflict(Exception):
    """Optimistic-concurrency failure for a workspace context write.

    Deliberately not a ``RepositoryError``: an out-of-date revision is a normal
    client-side race, and the route maps it to 409 instead of a database error.
    """

    def __init__(
        self,
        workspace_id: str,
        expected: int,
        current: int,
        context: dict[str, Any] | None,
    ) -> None:
        super().__init__(
            f"context_revision_conflict: {workspace_id} expected {expected} current {current}"
        )
        self.workspace_id = workspace_id
        self.expected = expected
        self.current = current
        self.context = context

# Distinguishes leaving the stored context untouched from clearing it.
_CONTEXT_UNSET: Any = object()


class WorkspaceRepositoryMixin:
    """Workspace metadata and revisioned context persistence."""

    @staticmethod
    def _context_payload(value: Any) -> dict[str, Any] | None:
        return json.loads(json.dumps(value)) if isinstance(value, dict) else None

    def _workspace_to_record(self, workspace: Workspace) -> dict[str, Any]:
        return {
            "id": workspace.id,
            "name": workspace.name,
            "description": workspace.description,
            "icon": workspace.icon,
            "color": workspace.color,
            "companion_profile_id": workspace.companion_profile_id,
            "default_model": workspace.default_model,
            "llm_profile_id": workspace.llm_profile_id,
            "plugin_preset": workspace.plugin_preset,
            "system_prompt": workspace.system_prompt,
            "tool_preset": workspace.tool_preset,
            "memory_scope": workspace.memory_scope,
            "mcp_preset_id": workspace.mcp_preset_id,
            "context": self._context_payload(workspace.context),
            "contextRevision": int(workspace.context_revision or 0),
            "created_at": _isoformat_or_none(workspace.created_at),
            "updated_at": _isoformat_or_none(workspace.updated_at),
        }

    def list_workspaces(self) -> list[dict[str, Any]]:
        session = self.SessionLocal()
        try:
            workspaces = session.query(Workspace).order_by(Workspace.updated_at.desc()).all()
            return [self._workspace_to_record(workspace) for workspace in workspaces]
        finally:
            session.close()

    def create_workspace(
        self,
        workspace_id: str,
        name: str,
        description: str | None = None,
        *,
        context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            workspace = Workspace(
                id=workspace_id,
                name=name,
                description=description,
                memory_scope="workspace",
                context=context,
                context_revision=1 if context is not None else 0,
            )
            session.add(workspace)
            session.commit()
            return self._workspace_to_record(workspace)
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_create_workspace: {exc}") from exc
        finally:
            session.close()

    def update_workspace(
        self,
        workspace_id: str,
        updates: dict[str, Any],
        *,
        context: Any = _CONTEXT_UNSET,
        expected_context_revision: int | None = None,
    ) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            workspace = session.query(Workspace).filter_by(id=workspace_id).first()
            if not workspace:
                raise NotFoundError(f"workspace_not_found: {workspace_id}")
            normalized_updates = dict(updates)
            if "llm_profile_id" in normalized_updates:
                profile_id = normalized_updates["llm_profile_id"]
                if profile_id is not None and not isinstance(profile_id, str):
                    raise DatabaseError("llm_profile_id must be a string or null")
                normalized_updates["llm_profile_id"] = profile_id.strip() or None if profile_id else None
            if "plugin_preset" in normalized_updates:
                preset = normalized_updates["plugin_preset"]
                if preset is not None:
                    if not isinstance(preset, list) or not all(isinstance(item, str) and item.strip() for item in preset):
                        raise DatabaseError("plugin_preset must be an array of non-empty plugin IDs or null")
                    normalized_updates["plugin_preset"] = sorted({item.strip() for item in preset})
            if "companion_profile_id" in normalized_updates:
                requested_companion_id = str(normalized_updates.get("companion_profile_id") or "default").strip() or "default"
                if session.query(Companion).filter_by(id=requested_companion_id).first() is None:
                    raise DatabaseError(f"invalid_companion_binding: {requested_companion_id}")
                normalized_updates["companion_profile_id"] = requested_companion_id
            if "tool_preset" in normalized_updates:
                raw_preset = normalized_updates["tool_preset"]
                if raw_preset is not None:
                    raw_preset = str(raw_preset).strip()
                    if raw_preset:
                        try:
                            parsed = json.loads(raw_preset)
                        except json.JSONDecodeError as exc:
                            raise DatabaseError(f"tool_preset is not valid JSON: {exc}") from exc
                        if not isinstance(parsed, list) or not all(isinstance(item, str) for item in parsed):
                            raise DatabaseError("tool_preset must be a JSON array of tool name strings")
                    else:
                        normalized_updates["tool_preset"] = None
            if "mcp_preset_id" in normalized_updates and normalized_updates["mcp_preset_id"] is not None:
                normalized_updates["mcp_preset_id"] = str(normalized_updates["mcp_preset_id"]).strip() or None
            if "memory_scope" in normalized_updates and normalized_updates["memory_scope"] is not None:
                memory_scope = str(normalized_updates["memory_scope"]).strip()
                if memory_scope not in {"global", "workspace", "session"}:
                    raise DatabaseError(f"invalid_memory_scope: {memory_scope}")
                normalized_updates["memory_scope"] = memory_scope

            values = {
                key: normalized_updates[key]
                for key in ["name", "description", "icon", "color", "companion_profile_id", "default_model", "llm_profile_id", "plugin_preset", "system_prompt", "tool_preset", "memory_scope", "mcp_preset_id"]
                if key in normalized_updates
            }
            if context is not _CONTEXT_UNSET:
                values["context"] = context
                values["context_revision"] = int(workspace.context_revision or 0) + 1
            values["updated_at"] = datetime.now(UTC)
            query = session.query(Workspace).filter(Workspace.id == workspace_id)
            if expected_context_revision is not None:
                query = query.filter(Workspace.context_revision == expected_context_revision)
            updated_count = query.update({**values})
            if not updated_count:
                session.rollback()
                current = session.query(Workspace).filter_by(id=workspace_id).first()
                if current is None:
                    raise NotFoundError(f"workspace_not_found: {workspace_id}")
                if expected_context_revision is None:
                    raise DatabaseError(f"workspace_update_no_rows: {workspace_id}")
                raise ContextRevisionConflict(
                    workspace_id,
                    expected_context_revision,
                    int(current.context_revision or 0),
                    self._context_payload(current.context),
                )
            session.commit()
            updated = session.query(Workspace).filter_by(id=workspace_id).first()
            if updated is None:
                raise NotFoundError(f"workspace_not_found: {workspace_id}")
            return self._workspace_to_record(updated)
        except ContextRevisionConflict:
            session.rollback()
            raise
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_update_workspace: {exc}") from exc
        finally:
            session.close()

    def import_workspace_context(self, workspace_id: str, context: dict[str, Any], revision: int) -> bool:
        """Seed context from the legacy sidecar without overwriting newer data."""
        session = self.SessionLocal()
        try:
            workspace = session.query(Workspace).filter_by(id=workspace_id).first()
            if workspace is None:
                return False
            if workspace.context is not None or int(workspace.context_revision or 0) > 0:
                return False
            workspace.context = context
            workspace.context_revision = max(int(revision), 1)
            session.commit()
            return True
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_import_workspace_context: {exc}") from exc
        finally:
            session.close()

    def delete_workspace(self, workspace_id: str, *, expected_context_revision: int | None = None) -> None:
        session = self.SessionLocal()
        try:
            if workspace_id == "default":
                raise DatabaseError("cannot_delete_default_workspace")
            target = session.query(Workspace).filter_by(id=workspace_id).first()
            if not target:
                raise NotFoundError(f"workspace_not_found: {workspace_id}")
            current_revision = int(target.context_revision or 0)
            if (
                expected_context_revision is not None
                and expected_context_revision != current_revision
            ):
                raise ContextRevisionConflict(
                    workspace_id,
                    expected_context_revision,
                    current_revision,
                    self._context_payload(target.context),
                )
            session.query(ChatSession).filter_by(workspace_id=workspace_id).update({"workspace_id": "default"})
            session.delete(target)
            session.commit()
        except ContextRevisionConflict:
            session.rollback()
            raise
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_delete_workspace: {exc}") from exc
        finally:
            session.close()
