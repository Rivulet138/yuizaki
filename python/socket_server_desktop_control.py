"""Desktop action and computer-use controls for the socket runtime."""
from __future__ import annotations

import time

from socket_server_desktop_actions import (
    desktop_action_status,
    disable_desktop_actions,
    discover_desktop_actions,
    enable_desktop_actions,
    emergency_stop_desktop_actions,
    grant_desktop_app,
    heartbeat_desktop_actions,
    rearm_desktop_actions,
)
from socket_server_payloads import _as_text

JsonDict = dict[str, object]


class SocketDesktopControlMixin:
    def _advance_interruption_epoch(self) -> int:
        self._interruption_epoch += 1
        return self._interruption_epoch

    def computer_use_status(self) -> JsonDict:
        controller = self.runtime.computer_use_controller
        desktop_controller = getattr(self.runtime, "desktop_action_controller", None)
        return {
            "scope": "device",
            "revision": self._interruption_epoch,
            "stopped": bool(controller is not None and controller.stop_epoch > 0),
            "degraded": self._computer_use_last_error is not None,
            "controller_stop_epoch": controller.stop_epoch if controller is not None else 0,
            "last_stop_at": self._computer_use_last_stop_at,
            "last_error": self._computer_use_last_error,
            "desktop_actions": desktop_controller.status() if desktop_controller is not None else None,
        }

    def desktop_action_status(self) -> JsonDict:
        return desktop_action_status(self.runtime)

    def enable_desktop_actions(self, *, lease_ttl_seconds: float = 5.0) -> JsonDict:
        return enable_desktop_actions(self.runtime, lease_ttl_seconds=lease_ttl_seconds)

    def disable_desktop_actions(self) -> JsonDict:
        return disable_desktop_actions(self.runtime)

    def rearm_desktop_actions(self, *, lease_ttl_seconds: float = 5.0) -> JsonDict:
        return rearm_desktop_actions(self.runtime, lease_ttl_seconds=lease_ttl_seconds)

    def heartbeat_desktop_actions(self, *, lease_epoch: int, lease_ttl_seconds: float = 5.0) -> JsonDict:
        return heartbeat_desktop_actions(
            self.runtime,
            lease_epoch=lease_epoch,
            lease_ttl_seconds=lease_ttl_seconds,
        )

    def discover_desktop_actions(
        self,
        *,
        ttl_seconds: float = 15.0,
        identity_secret: str | None = None,
    ) -> JsonDict:
        return discover_desktop_actions(
            self.runtime,
            ttl_seconds=ttl_seconds,
            identity_secret=identity_secret,
        )

    def grant_desktop_app(
        self,
        *,
        app_id: str,
        discovery_revision: int,
        allowed_actions: list[str],
        ttl_seconds: float = 30.0,
    ) -> JsonDict:
        return grant_desktop_app(
            self.runtime,
            app_id=app_id,
            discovery_revision=discovery_revision,
            allowed_actions=allowed_actions,
            ttl_seconds=ttl_seconds,
        )

    def emergency_stop_desktop_actions(self) -> JsonDict:
        return emergency_stop_desktop_actions(self.runtime)

    def emergency_stop_computer_use(self) -> JsonDict:
        targets = set(self.sessions)
        if self.generation_mgr is not None:
            targets.update(self.generation_mgr.active_session_ids())
        targets.update(self._visual_analysis_tasks)
        targets.update(self._latest_visual_frames)
        targets.update(self._latest_visual_observations)
        targets.update(
            _as_text(request.get("sid"))
            for request in self._visual_capture_requests.values()
            if _as_text(request.get("sid"))
        )
        targets.update(tool_sid for tool_sid, _request_id, _signal in self._tool_cancellation_signals.values())

        controller = self.runtime.computer_use_controller
        if controller is None:
            self._computer_use_last_error = "CU_CONTROLLER_UNAVAILABLE"
            raise RuntimeError("computer-use controller unavailable")

        controller_epoch = controller.emergency_stop()
        desktop_controller = getattr(self.runtime, "desktop_action_controller", None)
        desktop_status = desktop_controller.emergency_stop() if desktop_controller is not None else None
        self._interruption_epoch += 1
        interrupted_visual = 0
        interrupted_tools = 0
        interrupted_generations = 0
        for target in targets:
            if target in self._visual_analysis_tasks or target in self._latest_visual_frames or any(
                _as_text(request.get("sid")) == target for request in self._visual_capture_requests.values()
            ):
                interrupted_visual += 1
            self._clear_visual_context(target)
            interrupted_tools += int(self._cancel_direct_tool_calls(target))
            if self.generation_mgr is not None and self.generation_mgr.interrupt(target) is not None:
                interrupted_generations += 1

        self._computer_use_last_stop_at = time.time()
        self._computer_use_last_error = None
        return {
            "scope": "device",
            "revision": self._interruption_epoch,
            "controller_stop_epoch": controller_epoch,
            "desktop_actions": desktop_status,
            "interrupted_visual": interrupted_visual,
            "interrupted_tools": interrupted_tools,
            "interrupted_generations": interrupted_generations,
        }
