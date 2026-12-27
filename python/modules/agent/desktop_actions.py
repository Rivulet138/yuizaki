"""Fail-closed, host-scoped native window actions.

Native window identifiers never cross the adapter/controller boundary.  The
model receives short-lived random leases, and every live action re-discovers
and fingerprints its target immediately before the platform call.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import hashlib
import hmac
import json
import logging
import os
import secrets
import sys
import threading
import time
import weakref
from collections import OrderedDict
from collections.abc import Callable
from typing import Any, Literal

from .desktop_action_adapters import (
    MAX_LABEL_LENGTH as MAX_LABEL_LENGTH,  # noqa: PLC0414 - preserve the public adapter export
)
from .desktop_action_adapters import (
    MAX_WINDOWS,
    DesktopActionAdapter,
    DesktopActionError,
    DesktopActionStopFence,
    NativeDesktopResult,
    NativeWindowTarget,
    WindowDescriptor,
    WindowsDesktopActionAdapter,
    X11DesktopActionAdapter,
    _bounded_label,
)
from .desktop_action_driver import run_native_driver
from .desktop_action_scope import (
    DesktopActionScope,
    _AppGrant,
    _HostDiscovery,
    _opaque,
    _TargetLease,
    _validated_scope,
)
from .desktop_action_tools import register_desktop_tools
from .permission_receipt import PermissionReceipt, redact_permission_parameters
from .tool_registry import ToolRegistry, _verify_execution_permit


def create_system_desktop_adapter() -> DesktopActionAdapter:
    if os.name == "nt":
        return WindowsDesktopActionAdapter()
    if sys.platform.startswith("linux"):
        return X11DesktopActionAdapter()
    raise DesktopActionError(
        "DA_PLATFORM_UNSUPPORTED",
        "native desktop actions are unsupported on this platform",
    )


class SystemDesktopActionAdapter:
    """Lazy platform adapter preserving fail-closed construction on any host."""

    def __init__(self) -> None:
        self._resolved: DesktopActionAdapter | None = None

    def _adapter(self) -> DesktopActionAdapter:
        if self._resolved is None:
            self._resolved = create_system_desktop_adapter()
        return self._resolved

    def discover(self, *, limit: int = MAX_WINDOWS) -> list[NativeWindowTarget]:
        return self._adapter().discover(limit=limit)

    def focus(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        return self._adapter().focus(target, fence)

    def request_close(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        return self._adapter().request_close(target, fence)

    # Legacy methods cannot safely accept raw identifiers anymore.
    def list_windows(self, *, include_hidden: bool = False) -> list[WindowDescriptor]:
        del include_hidden
        raise DesktopActionError("DA_HOST_BINDING_REQUIRED", "window discovery requires a scoped controller")

    def focus_window(self, window_id: str) -> str:
        del window_id
        raise DesktopActionError("DA_HOST_BINDING_REQUIRED", "raw window actions are disabled")

    def close_window(self, window_id: str) -> str:
        del window_id
        raise DesktopActionError("DA_HOST_BINDING_REQUIRED", "raw window actions are disabled")


MAX_LEASE_TTL_SECONDS = 15.0
DEFAULT_HOST_LEASE_TTL_SECONDS = 5.0
MAX_HOST_LEASE_TTL_SECONDS = 30.0
DEFAULT_APP_GRANT_TTL_SECONDS = 30.0
MAX_APP_GRANT_TTL_SECONDS = 300.0
DEFAULT_ACTION_TIMEOUT_SECONDS = 1.0
MAX_ACTIVE_LEASES = 512
MAX_ACTIVE_APP_GRANTS = 512
MAX_USED_PERMITS = 2048
DESKTOP_ACTION_SCHEMA_VERSION = "yuizaki.desktop-action.v2"
activity_logger = logging.getLogger("yuizaki.activity")


class DesktopActionController:
    """Opaque lease authority and immediate revision/stop fencing."""

    def __init__(
        self,
        *,
        adapter: DesktopActionAdapter | None = None,
        clock: Callable[[], float] = time.monotonic,
        action_timeout_seconds: float = DEFAULT_ACTION_TIMEOUT_SECONDS,
        enabled: bool = False,
        identity_secret: bytes | None = None,
    ) -> None:
        self.adapter = adapter or SystemDesktopActionAdapter()
        self._clock = clock
        self._action_timeout_seconds = max(0.05, min(float(action_timeout_seconds), 5.0))
        self._enabled = bool(enabled)
        self._emergency_stopped = False
        self._feature_revision = 1
        self._stop_epoch = 0
        self._revocation_generation = 0
        self._lease_epoch = 1
        self._lease_deadline = (
            self._clock() + DEFAULT_HOST_LEASE_TTL_SECONDS if enabled else 0.0
        )
        self._identity_secret = identity_secret or secrets.token_bytes(32)
        if len(self._identity_secret) < 32:
            raise ValueError("desktop identity secret must contain at least 32 bytes")
        self._discovery_revision = 0
        self._grant_revision = 0
        self._host_discovery: _HostDiscovery | None = None
        self._app_grants: dict[str, _AppGrant] = {}
        self._leases: dict[str, _TargetLease] = {}
        self._bindings: dict[int, tuple[weakref.ReferenceType[Any], DesktopActionScope]] = {}
        self._used_permits: OrderedDict[str, None] = OrderedDict()
        self._lock = threading.RLock()
        self._driver_lock = threading.Lock()

    def status(self) -> dict[str, Any]:
        platform = "windows" if os.name == "nt" else ("linux" if sys.platform.startswith("linux") else "unsupported")
        reason: str | None = None
        available = False
        if os.name == "nt":
            available = True
        elif sys.platform.startswith("linux"):
            session_type = os.environ.get("XDG_SESSION_TYPE", "").strip().lower()
            if session_type == "wayland":
                reason = "DA_WAYLAND_UNSUPPORTED"
            elif (
                session_type != "x11"
                or not os.environ.get("DISPLAY")
                or not ctypes.util.find_library("X11")
            ):
                reason = "DA_X11_UNAVAILABLE"
            else:
                available = True
        else:
            reason = "DA_PLATFORM_UNSUPPORTED"
        with self._lock:
            self._expire_host_lease_locked()
            expires_in_ms = max(0, int((self._lease_deadline - self._clock()) * 1000)) if self._enabled else 0
            return {
                "enabled": self._enabled,
                "emergency_stopped": self._emergency_stopped,
                "available": available,
                "window_actions_available": available,
                "native_input_available": False,
                "feature_revision": self._feature_revision,
                "stop_epoch": self._stop_epoch,
                "lease_epoch": self._lease_epoch,
                "lease_expires_in_ms": expires_in_ms,
                "lease_deadline_monotonic_ms": int(self._lease_deadline * 1000) if self._enabled else 0,
                "schema_version": DESKTOP_ACTION_SCHEMA_VERSION,
                "platform": platform,
                "reason": reason,
            }

    def is_available(self) -> bool:
        """Report controller and host readiness for tool advertising."""
        status = self.status()
        return bool(
            status["enabled"]
            and status["window_actions_available"]
            and not status["emergency_stopped"]
        )

    @staticmethod
    def _host_ttl(ttl_seconds: object) -> float:
        if (
            isinstance(ttl_seconds, bool)
            or not isinstance(ttl_seconds, (int, float))
            or not 0 < float(ttl_seconds) <= MAX_HOST_LEASE_TTL_SECONDS
        ):
            raise DesktopActionError("DA_INVALID_HOST_LEASE_TTL", "host lease TTL is invalid")
        return float(ttl_seconds)

    def _expire_host_lease_locked(self) -> None:
        if self._enabled and self._clock() >= self._lease_deadline:
            self._enabled = False
            self._stop_epoch += 1
            self._feature_revision += 1
            self._revocation_generation += 1
            self._lease_epoch += 1
            self._revoke_all_locked()

    def _start_host_lease_locked(self, ttl_seconds: object) -> None:
        ttl = self._host_ttl(ttl_seconds)
        self._lease_epoch += 1
        self._lease_deadline = self._clock() + ttl

    def set_enabled(
        self,
        enabled: bool,
        *,
        lease_ttl_seconds: float = DEFAULT_HOST_LEASE_TTL_SECONDS,
    ) -> dict[str, Any]:
        if not isinstance(enabled, bool):
            raise DesktopActionError("DA_INVALID_FEATURE_STATE", "enabled must be boolean")
        with self._lock:
            self._expire_host_lease_locked()
            if enabled and self._emergency_stopped:
                raise DesktopActionError("DA_REARM_REQUIRED", "emergency stop must be explicitly rearmed")
            self._enabled = enabled
            self._feature_revision += 1
            self._stop_epoch += 1
            self._revocation_generation += 1
            self._revoke_all_locked()
            if enabled:
                self._start_host_lease_locked(lease_ttl_seconds)
            else:
                self._lease_deadline = 0.0
            activity_logger.info("Desktop actions %s", "enabled" if enabled else "disabled")
            return self.status()

    def rearm(self, *, lease_ttl_seconds: float = DEFAULT_HOST_LEASE_TTL_SECONDS) -> dict[str, Any]:
        with self._lock:
            self._enabled = True
            self._emergency_stopped = False
            self._feature_revision += 1
            self._stop_epoch += 1
            self._revocation_generation += 1
            self._revoke_all_locked()
            self._start_host_lease_locked(lease_ttl_seconds)
            activity_logger.info("Desktop actions rearmed")
            return self.status()

    def heartbeat(self, *, lease_epoch: int, lease_ttl_seconds: float = DEFAULT_HOST_LEASE_TTL_SECONDS) -> dict[str, Any]:
        if isinstance(lease_epoch, bool) or not isinstance(lease_epoch, int) or lease_epoch < 1:
            raise DesktopActionError("DA_INVALID_LEASE_EPOCH", "host lease epoch is invalid")
        ttl = self._host_ttl(lease_ttl_seconds)
        with self._lock:
            self._expire_host_lease_locked()
            if not self._enabled or self._emergency_stopped:
                raise DesktopActionError("DA_HOST_LEASE_EXPIRED", "desktop host lease is not active")
            if lease_epoch != self._lease_epoch:
                raise DesktopActionError("DA_HOST_LEASE_EPOCH_MISMATCH", "desktop host lease epoch changed")
            self._lease_deadline = self._clock() + ttl
            return self.status()

    def emergency_stop(self) -> dict[str, Any]:
        with self._lock:
            self._enabled = False
            self._emergency_stopped = True
            self._stop_epoch += 1
            self._feature_revision += 1
            self._revocation_generation += 1
            self._revoke_all_locked()
            self._lease_epoch += 1
            self._lease_deadline = 0.0
            activity_logger.warning("Desktop actions emergency stop activated")
            return self.status()

    def _revoke_all_locked(self) -> None:
        for lease in self._leases.values():
            lease.revoked = True
        self._bindings.clear()
        for grant in self._app_grants.values():
            grant.revoked = True
        self._host_discovery = None

    def revoke_all(self) -> int:
        with self._lock:
            self._feature_revision += 1
            self._revocation_generation += 1
            count = sum(not lease.revoked for lease in self._leases.values())
            self._revoke_all_locked()
            return count

    def revoke_target(self, target_lease: str) -> bool:
        with self._lock:
            lease = self._leases.get(_opaque(target_lease, "target_lease"))
            if lease is None:
                return False
            self._revocation_generation += 1
            lease.revoked = True
            return True

    def revoke_session(self, session_id: str) -> int:
        count = self._revoke_matching(lambda lease: lease.scope.session_id == session_id)
        with self._lock:
            self._bindings = {
                key: binding for key, binding in self._bindings.items()
                if binding[1].session_id != session_id
            }
        return count

    def revoke_scope(self, scope: DesktopActionScope) -> int:
        validated = _validated_scope(scope)
        count = self._revoke_matching(lambda lease: lease.scope == validated)
        with self._lock:
            self._bindings = {
                key: binding for key, binding in self._bindings.items()
                if binding[1] != validated
            }
        return count

    def _revoke_matching(self, predicate: Callable[[_TargetLease], bool]) -> int:
        with self._lock:
            count = 0
            matched = False
            for lease in self._leases.values():
                if predicate(lease):
                    matched = True
                    if not lease.revoked:
                        lease.revoked = True
                        count += 1
            if matched:
                self._revocation_generation += 1
            return count

    def bind_context(self, ctx: Any, *, trusted_scope: DesktopActionScope) -> None:
        scope = _validated_scope(trusted_scope)
        context_id = id(ctx)

        def remove(reference: weakref.ReferenceType[Any]) -> None:
            with self._lock:
                existing = self._bindings.get(context_id)
                if existing is not None and existing[0] is reference:
                    self._bindings.pop(context_id, None)

        try:
            reference = weakref.ref(ctx, remove)
        except TypeError as exc:
            raise DesktopActionError("DA_INVALID_CONTEXT", "context must support weak references") from exc
        with self._lock:
            self._expire_host_lease_locked()
            if not self._enabled:
                self._bindings.pop(context_id, None)
                return
            self._bindings[context_id] = (reference, scope)

    def _scope_for_context(self, ctx: Any) -> DesktopActionScope:
        with self._lock:
            self._expire_host_lease_locked()
            binding = self._bindings.get(id(ctx))
            if binding is None or binding[0]() is not ctx:
                raise DesktopActionError("DA_HOST_BINDING_REQUIRED", "trusted desktop context is unavailable")
            if not self._enabled:
                raise DesktopActionError("DA_FEATURE_DISABLED", "native desktop actions are disabled")
            if self._emergency_stopped:
                raise DesktopActionError("DA_REARM_REQUIRED", "desktop actions require explicit rearm")
            return binding[1]

    def _state(self) -> tuple[int, int, int, bool, bool]:
        with self._lock:
            self._expire_host_lease_locked()
            return (
                self._stop_epoch,
                self._feature_revision,
                self._revocation_generation,
                self._enabled,
                self._emergency_stopped,
            )

    def _app_scope_id(self, target: NativeWindowTarget) -> str:
        identity = target.app_fingerprint or target.app_label
        digest = hmac.new(self._identity_secret, f"app\x1f{identity}".encode(), hashlib.sha256).hexdigest()
        return f"das_app_{digest[:40]}"

    def _window_scope_id(self, target: NativeWindowTarget) -> str:
        identity = target.window_fingerprint or target.fingerprint
        digest = hmac.new(self._identity_secret, f"window\x1f{identity}".encode(), hashlib.sha256).hexdigest()
        return f"das_window_{digest[:40]}"

    def _configure_identity_secret_locked(self, identity_secret: str | None) -> None:
        if identity_secret is None:
            return
        material = identity_secret.encode("utf-8")
        if not material:
            raise DesktopActionError("DA_HOST_UNAUTHORIZED", "desktop host identity secret is unavailable")
        derived = hashlib.sha256(b"yuizaki.desktop.identity\x00" + material).digest()
        if secrets.compare_digest(derived, self._identity_secret):
            return
        self._identity_secret = derived
        self._feature_revision += 1
        self._revocation_generation += 1
        self._revoke_all_locked()
        self._host_discovery = None

    def host_discover(
        self,
        *,
        ttl_seconds: float = MAX_LEASE_TTL_SECONDS,
        identity_secret: str | None = None,
    ) -> dict[str, Any]:
        if isinstance(ttl_seconds, bool) or not isinstance(ttl_seconds, (int, float)) or not 0 < ttl_seconds <= MAX_LEASE_TTL_SECONDS:
            raise DesktopActionError("DA_INVALID_TTL", "host discovery TTL is invalid")
        with self._lock:
            self._expire_host_lease_locked()
            if not self._enabled:
                raise DesktopActionError("DA_HOST_LEASE_EXPIRED", "desktop host lease is not active")
            self._configure_identity_secret_locked(identity_secret)
        fence = self._new_fence()
        discovered = self._run_driver(lambda: self.adapter.discover(limit=MAX_WINDOWS), fence=fence, effect_possible=False)
        if not isinstance(discovered, list) or any(not isinstance(item, NativeWindowTarget) for item in discovered):
            raise DesktopActionError("DA_ADAPTER_RESULT_INVALID", "adapter discovery returned an invalid result")
        apps: dict[str, dict[str, Any]] = {}
        for target in discovered[:MAX_WINDOWS]:
            app_id = self._app_scope_id(target)
            app = apps.setdefault(app_id, {
                "app_id": app_id,
                "app_label": _bounded_label(target.app_label),
                "windows": [],
            })
            app["windows"].append({
                "window_id": self._window_scope_id(target),
                "title": _bounded_label(target.title),
                "visible": bool(target.visible),
            })
        with self._lock:
            fence.raise_if_stopped()
            self._discovery_revision += 1
            revision = self._discovery_revision
            self._host_discovery = _HostDiscovery(
                revision=revision,
                expires_at=self._clock() + float(ttl_seconds),
                app_scope_ids=frozenset(apps),
            )
        return {"code": "DA_HOST_DISCOVERY", "discovery_revision": revision, "apps": list(apps.values())}

    def grant_app(
        self,
        *,
        app_id: object,
        discovery_revision: object,
        allowed_actions: object,
        ttl_seconds: float = DEFAULT_APP_GRANT_TTL_SECONDS,
    ) -> dict[str, Any]:
        selected_app = _opaque(app_id, "app_id")
        if isinstance(discovery_revision, bool) or not isinstance(discovery_revision, int):
            raise DesktopActionError("DA_DISCOVERY_REVISION_INVALID", "discovery revision is invalid")
        if not isinstance(allowed_actions, list) or not allowed_actions:
            raise DesktopActionError("DA_APP_ACTIONS_INVALID", "allowed actions are required")
        actions = frozenset(allowed_actions)
        if actions - {"focus", "request_close"} or any(not isinstance(item, str) for item in allowed_actions):
            raise DesktopActionError("DA_APP_ACTIONS_INVALID", "allowed actions are invalid")
        if isinstance(ttl_seconds, bool) or not isinstance(ttl_seconds, (int, float)) or not 0 < ttl_seconds <= MAX_APP_GRANT_TTL_SECONDS:
            raise DesktopActionError("DA_INVALID_TTL", "app grant TTL is invalid")
        with self._lock:
            self._expire_host_lease_locked()
            self._prune_app_grants_locked()
            discovery = self._host_discovery
            if (
                discovery is None
                or discovery.revision != discovery_revision
                or self._clock() >= discovery.expires_at
            ):
                raise DesktopActionError("DA_DISCOVERY_STALE", "host discovery is stale")
            if selected_app not in discovery.app_scope_ids:
                raise DesktopActionError("DA_APP_SCOPE_MISMATCH", "application was not in host discovery")
            for existing in self._app_grants.values():
                existing.revoked = True
            for lease in self._leases.values():
                lease.revoked = True
            self._prune_app_grants_locked()
            if len(self._app_grants) >= MAX_ACTIVE_APP_GRANTS:
                raise DesktopActionError("DA_APP_GRANT_CAPACITY", "application grant capacity is exhausted")
            self._grant_revision += 1
            grant_id = f"dag_{secrets.token_urlsafe(24)}"
            grant = _AppGrant(
                grant_id=grant_id,
                app_scope_id=selected_app,
                allowed_actions=actions,
                expires_at=self._clock() + float(ttl_seconds),
                feature_revision=self._feature_revision,
                revision=self._grant_revision,
            )
            self._app_grants[grant_id] = grant
            return {
                "code": "DA_APP_GRANTED",
                "grant_id": grant_id,
                "app_id": selected_app,
                "allowed_actions": sorted(actions),
                "grant_revision": grant.revision,
                "expires_in_ms": max(0, int((grant.expires_at - self._clock()) * 1000)),
            }

    def _prune_app_grants_locked(self) -> None:
        now = self._clock()
        stale = [
            grant_id
            for grant_id, grant in self._app_grants.items()
            if (
                grant.revoked
                or now >= grant.expires_at
                or grant.feature_revision != self._feature_revision
            )
        ]
        for grant_id in stale:
            self._app_grants.pop(grant_id, None)

    def _active_grants_locked(self) -> dict[str, _AppGrant]:
        self._expire_host_lease_locked()
        self._prune_app_grants_locked()
        now = self._clock()
        return {
            grant.app_scope_id: grant
            for grant in self._app_grants.values()
            if not grant.revoked and now < grant.expires_at and grant.feature_revision == self._feature_revision
        }

    def _new_fence(self) -> DesktopActionStopFence:
        with self._lock:
            return DesktopActionStopFence(
                issued_stop_epoch=self._stop_epoch,
                issued_feature_revision=self._feature_revision,
                issued_revocation_generation=self._revocation_generation,
                _state_provider=self._state,
            )

    def _grant_is_active_for_lease(self, lease: _TargetLease, action: str) -> bool:
        with self._lock:
            self._expire_host_lease_locked()
            grant = self._app_grants.get(lease.app_grant_id)
            return bool(
                self._enabled
                and not self._emergency_stopped
                and grant is not None
                and not grant.revoked
                and self._clock() < grant.expires_at
                and grant.feature_revision == self._feature_revision
                and grant.revision == lease.app_grant_revision
                and grant.app_scope_id == lease.app_scope_id
                and action in grant.allowed_actions
            )

    def _latch_outcome_unknown(self) -> None:
        with self._lock:
            self._enabled = False
            self._emergency_stopped = True
            self._stop_epoch += 1
            self._feature_revision += 1
            self._revocation_generation += 1
            self._revoke_all_locked()

    def _run_driver(
        self,
        callback: Callable[[], object],
        *,
        fence: DesktopActionStopFence,
        effect_possible: bool,
    ) -> object:
        return run_native_driver(
            callback,
            fence=fence,
            effect_possible=effect_possible,
            driver_lock=self._driver_lock,
            timeout_seconds=self._action_timeout_seconds,
            latch_outcome_unknown=self._latch_outcome_unknown,
        )

    def _prune_leases_locked(self) -> None:
        now = self._clock()
        stale = [
            lease_id for lease_id, lease in self._leases.items()
            if lease.revoked or now >= lease.expires_at
        ]
        for lease_id in stale:
            self._leases.pop(lease_id, None)
        while len(self._leases) >= MAX_ACTIVE_LEASES:
            self._leases.pop(next(iter(self._leases)))

    def list_targets(self, ctx: Any, *, ttl_seconds: float = MAX_LEASE_TTL_SECONDS) -> dict[str, Any]:
        scope = self._scope_for_context(ctx)
        if isinstance(ttl_seconds, bool) or not isinstance(ttl_seconds, (int, float)) or not 0 < ttl_seconds <= MAX_LEASE_TTL_SECONDS:
            raise DesktopActionError("DA_INVALID_TTL", "target TTL must be greater than zero and at most 15 seconds")
        fence = self._new_fence()
        discovered = self._run_driver(
            lambda: self.adapter.discover(limit=MAX_WINDOWS),
            fence=fence,
            effect_possible=False,
        )
        if not isinstance(discovered, list):
            raise DesktopActionError("DA_ADAPTER_RESULT_INVALID", "adapter discovery returned an invalid result")
        targets = discovered[:min(MAX_WINDOWS, MAX_ACTIVE_LEASES)]
        if len(targets) > MAX_WINDOWS or any(not isinstance(target, NativeWindowTarget) for target in targets):
            raise DesktopActionError("DA_ADAPTER_RESULT_INVALID", "adapter discovery exceeded its contract")
        windows: list[dict[str, Any]] = []
        with self._lock:
            if scope != self._scope_for_context(ctx):
                raise DesktopActionError("DA_SCOPE_MISMATCH", "desktop context changed during discovery")
            fence.raise_if_stopped()
            grants = self._active_grants_locked()
            if not grants:
                raise DesktopActionError("DA_APP_GRANT_REQUIRED", "a fresh host application grant is required")
            self._prune_leases_locked()
            for target in targets:
                app_scope_id = self._app_scope_id(target)
                grant = grants.get(app_scope_id)
                if grant is None:
                    continue
                while len(self._leases) >= MAX_ACTIVE_LEASES:
                    self._leases.pop(next(iter(self._leases)))
                lease_id = f"da_{secrets.token_urlsafe(24)}"
                window_scope_id = self._window_scope_id(target)
                self._leases[lease_id] = _TargetLease(
                    target=target,
                    scope=scope,
                    expires_at=self._clock() + float(ttl_seconds),
                    feature_revision=self._feature_revision,
                    stop_epoch=self._stop_epoch,
                    revocation_generation=self._revocation_generation,
                    app_scope_id=app_scope_id,
                    window_scope_id=window_scope_id,
                    app_grant_id=grant.grant_id,
                    app_grant_revision=grant.revision,
                    allowed_actions=grant.allowed_actions,
                )
                windows.append({
                    "target_lease": lease_id,
                    "title": _bounded_label(target.title),
                    "app_label": _bounded_label(target.app_label),
                    "visible": bool(target.visible),
                    "expires_in_ms": int(float(ttl_seconds) * 1000),
                })
        return {"code": "DA_TARGETS_ISSUED", "windows": windows, "count": len(windows)}

    def _lease_for(self, ctx: Any, target_lease: object) -> tuple[str, _TargetLease]:
        lease_id = _opaque(target_lease, "target_lease")
        scope = self._scope_for_context(ctx)
        with self._lock:
            lease = self._leases.get(lease_id)
            if lease is None:
                raise DesktopActionError("DA_TARGET_UNKNOWN", "target lease is unknown")
            if lease.revoked:
                raise DesktopActionError("DA_TARGET_REVOKED", "target lease was revoked")
            if self._clock() >= lease.expires_at:
                lease.revoked = True
                raise DesktopActionError("DA_TARGET_EXPIRED", "target lease expired")
            if lease.scope != scope:
                raise DesktopActionError("DA_SCOPE_MISMATCH", "target lease belongs to another request scope")
            if lease.feature_revision != self._feature_revision:
                raise DesktopActionError("DA_REVISION_MISMATCH", "feature revision changed")
            if lease.stop_epoch != self._stop_epoch:
                raise DesktopActionError("DA_EMERGENCY_STOPPED", "stop epoch changed")
            if lease.revocation_generation != self._revocation_generation:
                raise DesktopActionError("DA_ACTION_REVOKED", "target authorization generation changed")
            grant = self._app_grants.get(lease.app_grant_id)
            if (
                grant is None
                or grant.revoked
                or self._clock() >= grant.expires_at
                or grant.feature_revision != self._feature_revision
                or grant.revision != lease.app_grant_revision
                or grant.app_scope_id != lease.app_scope_id
            ):
                lease.revoked = True
                raise DesktopActionError("DA_APP_GRANT_EXPIRED", "application grant is no longer valid")
            return lease_id, lease

    def _confirmation_summary(self, lease: _TargetLease, action: str) -> dict[str, str]:
        return {
            "action": action,
            "application": _bounded_label(lease.target.app_label) or "Application",
            "window_title": _bounded_label(lease.target.title) or "Untitled window",
        }

    def _digest(self, lease_id: str, lease: _TargetLease, action: str) -> str:
        material = json.dumps({
            "lease": lease_id,
            "fingerprint": lease.target.fingerprint,
            "scope": lease.scope.to_dict(),
            "action": action,
            "app_scope_id": lease.app_scope_id,
            "window_scope_id": lease.window_scope_id,
            "confirmation_summary": self._confirmation_summary(lease, action),
            "feature_revision": lease.feature_revision,
            "stop_epoch": lease.stop_epoch,
            "revocation_generation": lease.revocation_generation,
        }, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(material.encode("utf-8")).hexdigest()

    def preview(self, ctx: Any, *, target_lease: object, action: object) -> dict[str, Any]:
        if not isinstance(action, str) or action not in {"focus", "request_close"}:
            raise DesktopActionError("DA_INVALID_ACTION", "action must be focus or request_close")
        lease_id, lease = self._lease_for(ctx, target_lease)
        if action not in lease.allowed_actions:
            raise DesktopActionError("DA_APP_ACTION_DENIED", "application grant does not allow this action")
        confirmation_summary = self._confirmation_summary(lease, action)
        return {
            "code": "DA_PREVIEW",
            "action": action,
            "target_lease": lease_id,
            "preview_digest": self._digest(lease_id, lease, action),
            "confirmation_summary": confirmation_summary,
            "evidence": {
                "title": _bounded_label(lease.target.title),
                "app_label": _bounded_label(lease.target.app_label),
                "feature_revision": lease.feature_revision,
                "stop_epoch": lease.stop_epoch,
                "expires_in_ms": max(0, int((lease.expires_at - self._clock()) * 1000)),
            },
        }

    def _permit_claims(self, ctx: Any, action: str, target_lease: object) -> str:
        try:
            lease_id, lease = self._lease_for(ctx, target_lease)
            return self._digest(lease_id, lease, action)
        except DesktopActionError as exc:
            # ToolExecutor claim construction must remain total.  The context
            # handler repeats authoritative validation and returns the typed
            # rejection instead of allowing a pre-handler exception to escape.
            material = json.dumps(
                {"rejected": exc.code, "context_id": id(ctx), "action": action},
                sort_keys=True,
                separators=(",", ":"),
            )
            return hashlib.sha256(material.encode("utf-8")).hexdigest()

    def perform(
        self,
        ctx: Any,
        *,
        tool_name: str,
        target_lease: object,
        action: Literal["focus", "request_close"],
        preview_digest: object,
        confirmation_summary: object,
        permission_receipt: PermissionReceipt | None,
        tool_args: dict[str, Any],
        execution_permit: object,
    ) -> dict[str, Any]:
        lease_id, lease = self._lease_for(ctx, target_lease)
        if action not in lease.allowed_actions:
            raise DesktopActionError("DA_APP_ACTION_DENIED", "application grant does not allow this action")
        expected_digest = self._digest(lease_id, lease, action)
        if not isinstance(preview_digest, str) or not secrets.compare_digest(preview_digest, expected_digest):
            raise DesktopActionError("DA_PREVIEW_MISMATCH", "preview digest does not match the live target")
        expected_summary = self._confirmation_summary(lease, action)
        if confirmation_summary != expected_summary:
            raise DesktopActionError("DA_CONFIRMATION_MISMATCH", "confirmation summary does not match the target")
        permit_nonce = _verify_execution_permit(
            execution_permit,
            tool_name=tool_name,
            parameters=tool_args,
            ctx=ctx,
            receipt=permission_receipt,
            claims=expected_digest,
        )
        if permit_nonce is None:
            raise DesktopActionError("DA_PERMISSION_REQUIRED", "a verified execution permit is required")
        if (
            permission_receipt is None
            or permission_receipt.decision != "allowed"
            or permission_receipt.reason_code != "user_allowed"
            or permission_receipt.decided_at is None
            or permission_receipt.capability_id != tool_name
        ):
            raise DesktopActionError("DA_PERMISSION_REQUIRED", "a fresh matching user permission is required")
        with self._lock:
            if permit_nonce in self._used_permits:
                raise DesktopActionError("DA_PERMISSION_REPLAY", "execution permit was already consumed")
            self._used_permits[permit_nonce] = None
            while len(self._used_permits) > MAX_USED_PERMITS:
                self._used_permits.popitem(last=False)
            # One live action consumes the lease before crossing the native boundary.
            lease.revoked = True
            fence = DesktopActionStopFence(
                issued_stop_epoch=self._stop_epoch,
                issued_feature_revision=self._feature_revision,
                issued_revocation_generation=self._revocation_generation,
                _state_provider=self._state,
                _authorization_provider=lambda: self._grant_is_active_for_lease(lease, action),
            )

        def transaction() -> tuple[NativeWindowTarget, NativeDesktopResult]:
            # Discovery, target revalidation, effect and the adapter's bounded
            # postcondition check are one serialized native transaction.
            current = next(
                (item for item in self.adapter.discover(limit=MAX_WINDOWS) if item.native_id == lease.target.native_id),
                None,
            )
            if current is None:
                raise DesktopActionError("DA_TARGET_GONE", "target window no longer exists")
            if not secrets.compare_digest(current.fingerprint, lease.target.fingerprint):
                raise DesktopActionError("DA_TARGET_RECYCLED", "target window identity changed")
            current_app_scope_id = self._app_scope_id(current)
            if not secrets.compare_digest(current_app_scope_id, lease.app_scope_id):
                raise DesktopActionError("DA_APP_SCOPE_MISMATCH", "target application identity changed")
            current_window_scope_id = self._window_scope_id(current)
            if not secrets.compare_digest(current_window_scope_id, lease.window_scope_id):
                raise DesktopActionError("DA_WINDOW_SCOPE_MISMATCH", "target window scope changed")
            with self._lock:
                self._expire_host_lease_locked()
                if not self._enabled:
                    raise DesktopActionError("DA_HOST_LEASE_EXPIRED", "desktop host lease is not active")
                if self._emergency_stopped:
                    raise DesktopActionError("DA_REARM_REQUIRED", "desktop actions require explicit rearm")
                grant = self._app_grants.get(lease.app_grant_id)
                if (
                    grant is None
                    or grant.revoked
                    or self._clock() >= grant.expires_at
                    or grant.feature_revision != self._feature_revision
                    or grant.revision != lease.app_grant_revision
                    or grant.app_scope_id != lease.app_scope_id
                ):
                    raise DesktopActionError("DA_APP_GRANT_EXPIRED", "application grant is no longer valid")
                if action not in grant.allowed_actions:
                    raise DesktopActionError("DA_APP_ACTION_DENIED", "application grant does not allow this action")
                if current_app_scope_id != lease.app_scope_id:
                    raise DesktopActionError("DA_APP_SCOPE_MISMATCH", "target application identity changed")
                if current_window_scope_id != lease.window_scope_id:
                    raise DesktopActionError("DA_WINDOW_SCOPE_MISMATCH", "target window scope changed")
                fence.raise_if_stopped()
            result = (
                self.adapter.focus(current, fence)
                if action == "focus"
                else self.adapter.request_close(current, fence)
            )
            return current, result

        transaction_result = self._run_driver(transaction, fence=fence, effect_possible=True)
        if (
            not isinstance(transaction_result, tuple)
            or len(transaction_result) != 2
            or not isinstance(transaction_result[0], NativeWindowTarget)
            or not isinstance(transaction_result[1], NativeDesktopResult)
        ):
            raise DesktopActionError("DA_ADAPTER_RESULT_INVALID", "adapter returned an invalid result")
        current, result = transaction_result
        if len(result.evidence) > 8 or any(
            not isinstance(key, str) or not isinstance(item, str)
            or len(key) > 64 or len(item) > 256
            for key, item in result.evidence.items()
        ):
            raise DesktopActionError("DA_ADAPTER_RESULT_INVALID", "adapter evidence exceeded bounds")
        fence.raise_if_stopped()
        before = {"title": _bounded_label(current.title), "app_label": _bounded_label(current.app_label)}
        safe_adapter_evidence, _redacted_paths = redact_permission_parameters(dict(result.evidence))
        return {
            "code": "DA_FOCUSED" if action == "focus" else "DA_CLOSE_REQUESTED",
            "action": action,
            "target_lease": lease_id,
            "evidence": {
                "before": before,
                "completion": result.category,
                "adapter": safe_adapter_evidence,
                "feature_revision": fence.issued_feature_revision,
                "stop_epoch": fence.issued_stop_epoch,
            },
        }


def register_desktop_action_tools(
    registry: ToolRegistry,
    *,
    adapter: DesktopActionAdapter | None = None,
    controller: DesktopActionController | None = None,
) -> DesktopActionAdapter:
    """Register scoped desktop tools; return the adapter for legacy runtime callers."""
    return register_desktop_tools(registry, controller or DesktopActionController(adapter=adapter))
