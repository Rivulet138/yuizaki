from __future__ import annotations

from typing import Any

from modules.agent.desktop_actions import DesktopActionController

JsonDict = dict[str, object]


def require_desktop_action_controller(runtime: object) -> DesktopActionController:
    controller = getattr(runtime, 'desktop_action_controller', None)
    if controller is None:
        raise RuntimeError('desktop action controller unavailable')
    return controller


def desktop_action_status(runtime: object) -> JsonDict:
    return require_desktop_action_controller(runtime).status()


def enable_desktop_actions(runtime: object, *, lease_ttl_seconds: float = 5.0) -> JsonDict:
    return require_desktop_action_controller(runtime).set_enabled(True, lease_ttl_seconds=lease_ttl_seconds)


def disable_desktop_actions(runtime: object) -> JsonDict:
    return require_desktop_action_controller(runtime).set_enabled(False)


def rearm_desktop_actions(runtime: object, *, lease_ttl_seconds: float = 5.0) -> JsonDict:
    return require_desktop_action_controller(runtime).rearm(lease_ttl_seconds=lease_ttl_seconds)


def heartbeat_desktop_actions(
    runtime: object,
    *,
    lease_epoch: int,
    lease_ttl_seconds: float = 5.0,
) -> JsonDict:
    return require_desktop_action_controller(runtime).heartbeat(
        lease_epoch=lease_epoch,
        lease_ttl_seconds=lease_ttl_seconds,
    )


def discover_desktop_actions(
    runtime: object,
    *,
    ttl_seconds: float = 15.0,
    identity_secret: str | None = None,
) -> JsonDict:
    return require_desktop_action_controller(runtime).host_discover(
        ttl_seconds=ttl_seconds,
        identity_secret=identity_secret,
    )


def grant_desktop_app(
    runtime: object,
    *,
    app_id: str,
    discovery_revision: int,
    allowed_actions: list[str],
    ttl_seconds: float = 30.0,
) -> JsonDict:
    return require_desktop_action_controller(runtime).grant_app(
        app_id=app_id,
        discovery_revision=discovery_revision,
        allowed_actions=allowed_actions,
        ttl_seconds=ttl_seconds,
    )


def emergency_stop_desktop_actions(runtime: object) -> JsonDict:
    return require_desktop_action_controller(runtime).emergency_stop()
