"""Scope validation and records for native desktop action leases."""

from __future__ import annotations

from dataclasses import dataclass

from .desktop_action_adapters import DesktopActionError, NativeWindowTarget


def _opaque(value: object, field_name: str) -> str:
    if not isinstance(value, str):
        raise DesktopActionError("DA_INVALID_SCOPE", f"{field_name} must be an opaque string")
    clean = value.strip()
    if not clean or len(clean) > 256 or any(ord(char) < 32 for char in clean):
        raise DesktopActionError("DA_INVALID_SCOPE", f"{field_name} is invalid")
    return clean


@dataclass(frozen=True)
class DesktopActionScope:
    workspace_id: str
    session_id: str
    turn_id: str
    request_id: str
    generation_id: str
    interruption_epoch: int

    def to_dict(self) -> dict[str, str | int]:
        return {
            "workspace_id": self.workspace_id,
            "session_id": self.session_id,
            "turn_id": self.turn_id,
            "request_id": self.request_id,
            "generation_id": self.generation_id,
            "interruption_epoch": self.interruption_epoch,
        }


_SCOPE_FIELDS = (
    "workspace_id", "session_id", "turn_id", "request_id",
    "generation_id",
)


def _validated_scope(scope: DesktopActionScope) -> DesktopActionScope:
    values = scope.to_dict()
    epoch = values.get("interruption_epoch")
    if isinstance(epoch, bool) or not isinstance(epoch, int) or epoch < 0:
        raise DesktopActionError("DA_INVALID_SCOPE", "interruption_epoch must be non-negative")
    return DesktopActionScope(
        **{field_name: _opaque(values.get(field_name), field_name) for field_name in _SCOPE_FIELDS},
        interruption_epoch=epoch,
    )


@dataclass
class _TargetLease:
    target: NativeWindowTarget
    scope: DesktopActionScope
    expires_at: float
    feature_revision: int
    stop_epoch: int
    revocation_generation: int
    app_scope_id: str
    window_scope_id: str
    app_grant_id: str
    app_grant_revision: int
    allowed_actions: frozenset[str]
    revoked: bool = False


@dataclass
class _AppGrant:
    grant_id: str
    app_scope_id: str
    allowed_actions: frozenset[str]
    expires_at: float
    feature_revision: int
    revision: int
    revoked: bool = False


@dataclass
class _HostDiscovery:
    revision: int
    expires_at: float
    app_scope_ids: frozenset[str]
