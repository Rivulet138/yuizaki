# pyright: reportUnusedFunction=false

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from database.repository import (
    ContextRevisionConflict,
    DatabaseError,
    NotFoundError,
    validate_persona_overrides,
)
from modules.system.workspace_context_store import validate_context_payload


def create_workspace_router(
    get_db_repo: Callable[[], Any],
    get_mcp_manager: Callable[[], Any] | None = None,
    get_active_workspace_id: Callable[[], str] | None = None,
) -> APIRouter:
    router = APIRouter(tags=["workspace"])

    def _with_context(workspace: Any) -> Any:
        """Normalize the context fields the repository ships with each row.

        Context lives on the workspace row, so reading it back never needs a
        second store; a repo that does not model it yields the empty shape.
        """
        if not isinstance(workspace, dict):
            return workspace
        context = workspace.get("context")
        revision = workspace.get("contextRevision")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
            revision = 0
        return {
            **workspace,
            "context": context if isinstance(context, dict) else None,
            "contextRevision": revision,
        }

    def _active_workspace_id() -> str | None:
        if get_active_workspace_id is None:
            return None
        workspace_id = str(get_active_workspace_id() or "").strip()
        return workspace_id or None

    async def _enforce_active_session_workspace(db_repo: Any, session_id: str, workspace_id: str | None = None) -> JSONResponse | None:
        requested_workspace_id = str(workspace_id or "").strip() or None
        allowed_workspace_id = requested_workspace_id or _active_workspace_id()
        if allowed_workspace_id is None:
            return None
        try:
            session_workspace_id = await run_in_threadpool(db_repo.get_session_workspace_id, session_id)
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        if session_workspace_id != allowed_workspace_id:
            return JSONResponse(
                {
                    "error": "workspace_mismatch",
                    "message": "Session does not belong to the active workspace",
                    "active_workspace_id": _active_workspace_id(),
                    "requested_workspace_id": requested_workspace_id,
                    "session_workspace_id": session_workspace_id,
                },
                status_code=403,
            )
        return None

    @router.get("/api/workspaces")
    async def list_workspaces():
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        workspaces = await run_in_threadpool(db_repo.list_workspaces)
        return {
            "workspaces": [
                _with_context(workspace)
                for workspace in (workspaces if isinstance(workspaces, list) else [])
            ]
        }

    @router.post("/api/workspaces")
    async def create_workspace(payload: dict[str, Any]):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        workspace_id = str(payload.get("id") or f"ws_{payload.get('name', 'workspace')}").strip()
        context = payload.get("context")
        if context is not None and not isinstance(context, dict):
            return JSONResponse({"error": "context_must_be_a_json_object"}, status_code=400)
        try:
            if context is not None:
                validate_context_payload(context)
            create_kwargs: dict[str, Any] = {
                "workspace_id": workspace_id,
                "name": str(payload.get("name") or "新场景"),
                "description": payload.get("description"),
            }
            if context is not None:
                create_kwargs["context"] = context
            workspace = await run_in_threadpool(db_repo.create_workspace, **create_kwargs)
            if payload.get("companion_profile_id"):
                workspace = await run_in_threadpool(db_repo.update_workspace, workspace_id, {"companion_profile_id": payload.get("companion_profile_id")})
            return _with_context(workspace)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.patch("/api/workspaces/{workspace_id:path}")
    async def update_workspace(workspace_id: str, payload: dict[str, Any]):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        updates = dict(payload)
        context_supplied = "context" in updates
        context = updates.pop("context", None)
        expected_revision = updates.pop("contextRevision", None)
        if expected_revision is not None:
            if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 0:
                return JSONResponse({"error": "contextRevision_must_be_a_non_negative_integer"}, status_code=400)
        if context is not None and not isinstance(context, dict):
            return JSONResponse({"error": "context_must_be_a_json_object"}, status_code=400)
        try:
            context_kwargs: dict[str, Any] = {}
            if context_supplied:
                if context is not None:
                    validate_context_payload(context)
                # One transaction writes the context and the metadata it
                # belongs to, so neither can be observed half applied.
                context_kwargs["context"] = context
                context_kwargs["expected_context_revision"] = expected_revision
            workspace = await run_in_threadpool(
                db_repo.update_workspace,
                workspace_id,
                updates,
                **context_kwargs,
            )
            return _with_context(workspace)
        except ContextRevisionConflict as exc:
            return JSONResponse(
                {
                    "error": "context_revision_conflict",
                    "message": "Workspace context was modified elsewhere",
                    "workspace_id": workspace_id,
                    "expectedRevision": exc.expected,
                    "contextRevision": exc.current,
                    "context": exc.context,
                },
                status_code=409,
            )
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.delete("/api/workspaces/{workspace_id:path}")
    async def delete_workspace(workspace_id: str, contextRevision: int | None = None):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        if contextRevision is not None and contextRevision < 0:
            return JSONResponse({"error": "contextRevision_must_be_a_non_negative_integer"}, status_code=400)
        try:
            await run_in_threadpool(
                db_repo.delete_workspace,
                workspace_id,
                expected_context_revision=contextRevision,
            )
            return {"status": "deleted"}
        except ContextRevisionConflict as exc:
            return JSONResponse(
                {
                    "error": "context_revision_conflict",
                    "workspace_id": workspace_id,
                    "expectedRevision": exc.expected,
                    "contextRevision": exc.current,
                    "context": exc.context,
                },
                status_code=409,
            )
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.get("/api/workspaces/{workspace_id:path}/sessions")
    async def list_workspace_sessions(workspace_id: str):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        try:
            sessions = await run_in_threadpool(db_repo.list_workspace_sessions, workspace_id)
            return {"workspace_id": workspace_id, "sessions": sessions}
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.post("/api/workspaces/{workspace_id:path}/sessions")
    async def create_workspace_session(workspace_id: str, payload: dict[str, Any]):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        try:
            updates = {}
            if "persona_overrides" in payload:
                updates["persona_overrides"] = validate_persona_overrides(payload["persona_overrides"])
            return await run_in_threadpool(
                db_repo.create_chat_session, workspace_id, payload.get("title"), **updates,
            )
        except (TypeError, ValueError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=422)
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.post("/api/session-branches")
    async def branch_session(payload: dict[str, Any]):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        source_session_id = str(payload.get("source_session_id") or "").strip()
        message_id = payload.get("message_id")
        if not source_session_id or not isinstance(message_id, int):
            return JSONResponse({"error": "source_session_id_and_message_id_required"}, status_code=422)
        workspace_id = str(payload.get("workspace_id") or "").strip() or None
        guard = await _enforce_active_session_workspace(db_repo, source_session_id, workspace_id)
        if guard is not None:
            return guard
        try:
            return await run_in_threadpool(
                db_repo.branch_chat_session,
                source_session_id,
                message_id,
                title=payload.get("title"),
                workspace_id=workspace_id,
            )
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.patch("/api/sessions/{session_id}")
    async def update_session(session_id: str, payload: dict[str, Any], workspace_id: str | None = None):
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        guard = await _enforce_active_session_workspace(db_repo, session_id, workspace_id)
        if guard is not None:
            return guard
        try:
            updates = {
                key: payload[key]
                for key in ("summary", "pinned", "title", "archived", "persona_overrides")
                if key in payload
            }
            if "persona_overrides" in updates:
                updates["persona_overrides"] = validate_persona_overrides(updates["persona_overrides"])
            return await run_in_threadpool(
                db_repo.update_chat_session,
                session_id,
                workspace_id=workspace_id or _active_workspace_id(),
                **updates,
            )
        except (TypeError, ValueError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=422)
        except NotFoundError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except DatabaseError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)

    @router.get("/api/workspaces/{workspace_id:path}/effective-preset")
    async def effective_preset(workspace_id: str):
        """Return the resolved tool allow-list and MCP server config for a workspace."""
        import json as _json
        db_repo = get_db_repo()
        if not db_repo:
            return JSONResponse({"error": "Database not initialized"}, status_code=503)
        workspaces = await run_in_threadpool(db_repo.list_workspaces)
        workspace = next((w for w in workspaces if w.get("id") == workspace_id), None)
        if workspace is None:
            return JSONResponse({"error": f"workspace_not_found: {workspace_id}"}, status_code=404)

        # Resolve tool allow-list
        raw_tool_preset = workspace.get("tool_preset")
        tool_names: list[str] = []
        if isinstance(raw_tool_preset, str) and raw_tool_preset.strip():
            try:
                parsed = _json.loads(raw_tool_preset)
                if isinstance(parsed, list):
                    tool_names = [str(item) for item in parsed if isinstance(item, str)]
            except _json.JSONDecodeError:
                pass

        # Resolve MCP preset
        mcp_preset_id = workspace.get("mcp_preset_id")
        mcp_server: dict[str, Any] | None = None
        if mcp_preset_id and get_mcp_manager is not None:
            manager = get_mcp_manager()
            if manager is not None:
                server = manager.servers.get(mcp_preset_id)
                if server is not None:
                    mcp_server = {
                        "name": server.name,
                        "base_url": server.public_base_url,
                        "transport": server.transport,
                        "enabled": server.enabled,
                    }

        return {
            "workspace_id": workspace_id,
            "tool_names": tool_names,
            "llm_profile_id": workspace.get("llm_profile_id"),
            "default_model": workspace.get("default_model"),
            "companion_profile_id": workspace.get("companion_profile_id"),
            "plugin_preset": workspace.get("plugin_preset"),
            "mcp_preset_id": mcp_preset_id,
            "mcp_server": mcp_server,
        }

    return router
