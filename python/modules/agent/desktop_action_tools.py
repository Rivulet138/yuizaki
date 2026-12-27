"""Tool declarations and result handling for desktop window operations."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import TYPE_CHECKING, Any, Literal

from .desktop_action_adapters import (
    MAX_LABEL_LENGTH,
    DesktopActionAdapter,
    DesktopActionError,
)
from .tool_registry import ToolDefinition, ToolRegistry
from .tool_result import ToolResultEnvelope

if TYPE_CHECKING:
    from .desktop_actions import DesktopActionController


def _result(tool_name: str, callback: Callable[[], dict[str, Any]]) -> ToolResultEnvelope:
    try:
        value = callback()
        return ToolResultEnvelope(
            success=True,
            content=json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")),
            source="builtin",
            tool_name=tool_name,
            data=value,
        )
    except DesktopActionError as exc:
        data: dict[str, Any] = {"code": exc.code}
        if exc.category:
            data["failure_category"] = exc.category
        return ToolResultEnvelope(
            success=False, content="", source="builtin", tool_name=tool_name,
            data=data, error=f"{exc.code}: {exc}",
            outcome="unknown_effect" if exc.code == "DA_OUTCOME_UNKNOWN" else "known_failure",
            retryable=False if exc.code == "DA_OUTCOME_UNKNOWN" else None,
        )


def _closed_handler(tool_name: str) -> ToolResultEnvelope:
    return _result(tool_name, lambda: (_ for _ in ()).throw(
        DesktopActionError("DA_HOST_BINDING_REQUIRED", "direct desktop handlers are disabled")
    ))


def _target_schema(*, with_preview: bool = False) -> dict[str, Any]:
    properties: dict[str, Any] = {
        "target_lease": {"type": "string", "minLength": 16, "maxLength": 128},
    }
    required = ["target_lease"]
    if with_preview:
        properties["preview_digest"] = {"type": "string", "pattern": "^[a-f0-9]{64}$"}
        properties["confirmation_summary"] = {
            "type": "object",
            "properties": {
                "action": {"enum": ["focus", "request_close"]},
                "application": {"type": "string", "minLength": 1, "maxLength": MAX_LABEL_LENGTH},
                "window_title": {"type": "string", "minLength": 1, "maxLength": MAX_LABEL_LENGTH},
            },
            "required": ["action", "application", "window_title"],
            "additionalProperties": False,
        }
        required.append("preview_digest")
        required.append("confirmation_summary")
    return {"type": "object", "properties": properties, "required": required, "additionalProperties": False}

def register_desktop_tools(
    registry: ToolRegistry,
    resolved: DesktopActionController,
) -> DesktopActionAdapter:
    registry.register(ToolDefinition(
        name="desktop.list_windows",
        description="List visible desktop windows as short-lived opaque target leases.",
        source="builtin",
        parameters={"type": "object", "properties": {}, "additionalProperties": False},
        handler=lambda _args: _closed_handler("desktop.list_windows"),
        context_handler=lambda _args, ctx, _receipt, _permit: _result(
            "desktop.list_windows", lambda: resolved.list_targets(ctx)
        ),
        effect_kind="read",
        risk_level="safe",
        tags=["desktop", "window", "discovery", "lease"],
        scopes=["desktop:read"],
    ), availability_check=resolved.is_available)
    registry.register(ToolDefinition(
        name="desktop.preview_action",
        description="Create a pure digest-bound preview for focus or graceful close.",
        source="builtin",
        parameters={
            "type": "object",
            "properties": {
                "target_lease": {"type": "string", "minLength": 16, "maxLength": 128},
                "action": {"enum": ["focus", "request_close"]},
            },
            "required": ["target_lease", "action"],
            "additionalProperties": False,
        },
        handler=lambda _args: _closed_handler("desktop.preview_action"),
        context_handler=lambda args, ctx, _receipt, _permit: _result(
            "desktop.preview_action",
            lambda: resolved.preview(ctx, target_lease=args.get("target_lease"), action=args.get("action")),
        ),
        effect_kind="read",
        risk_level="safe",
        tags=["desktop", "window", "preview", "dry-run"],
        scopes=["desktop:preview"],
    ), availability_check=resolved.is_available)

    def register_live(tool_name: str, action: Literal["focus", "request_close"], *, close: bool) -> None:
        registry.register(ToolDefinition(
            name=tool_name,
            description=(
                "Request a graceful application close for one previewed target lease."
                if close else "Focus one previewed target lease after explicit application permission."
            ),
            source="builtin",
                parameters=_target_schema(with_preview=True),
            handler=lambda _args: _closed_handler(tool_name),
            context_handler=lambda args, ctx, receipt, permit: _result(
                tool_name,
                lambda: resolved.perform(
                    ctx,
                    tool_name=tool_name,
                    target_lease=args.get("target_lease"),
                    action=action,
                    preview_digest=args.get("preview_digest"),
                    confirmation_summary=args.get("confirmation_summary"),
                    permission_receipt=receipt,
                    tool_args=args,
                    execution_permit=permit,
                ),
            ),
            effect_kind="write",
            execution_permit_claims=lambda args, ctx: resolved._permit_claims(
                ctx, action, args.get("target_lease")
            ),
            require_confirm=True,
            risk_level="high" if close else "low",
            tags=["desktop", "window", "side-effect", "close" if close else "focus"],
            scopes=["desktop:close" if close else "desktop:focus"],
            allow_remembered_decision=False,
        ), availability_check=resolved.is_available)

    register_live("desktop.focus_window", "focus", close=False)
    register_live("desktop.request_close", "request_close", close=True)
    # Compatibility alias retains the exact same lease/preview/permit contract.
    register_live("desktop.close_window", "request_close", close=True)
    return resolved.adapter
