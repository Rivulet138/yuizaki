"""Desktop host perception provider assembly for the Socket.IO runtime."""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from modules.agent import (
    AuthorizedHostPerceptionProvider,
    CallableHostPerceptionCollector,
    PerceptionProviderRegistry,
    PerceptionProviderSpec,
    PerceptionRequest,
    authorized_host_spec,
)
from modules.agent.electron_perception import ElectronPerceptionCollector
from socket_server_visual_capture import (
    MAX_VISUAL_FRAME_BYTES,
    VISUAL_CONTEXT_TTL_SECONDS,
)

PermissionChecker = Callable[[PerceptionRequest, PerceptionProviderSpec], bool | Awaitable[bool]]
PerceptionCollector = Callable[[PerceptionRequest], dict[str, Any] | Awaitable[dict[str, Any]]]


def create_socket_perception_registry(
    *,
    permission_checker: PermissionChecker,
    collect_authorized_screenshot: PerceptionCollector,
    collect_authorized_ocr: PerceptionCollector,
) -> PerceptionProviderRegistry:
    """Build request-scoped providers available to the desktop socket runtime."""
    registry = PerceptionProviderRegistry(permission_checker=permission_checker)
    image_payload_limit = (MAX_VISUAL_FRAME_BYTES * 4 // 3) + 128 * 1024
    registry.register(AuthorizedHostPerceptionProvider(
        authorized_host_spec(
            name="desktop-screenshot",
            capability="screenshot",
            ttl_seconds=VISUAL_CONTEXT_TTL_SECONDS,
            max_payload_bytes=image_payload_limit,
        ),
        CallableHostPerceptionCollector(collect_authorized_screenshot),
    ))
    for capability in (
        "screenshot", "target_window", "active_application", "selected_file", "clipboard",
    ):
        registry.register(AuthorizedHostPerceptionProvider(
            authorized_host_spec(
                name=f"electron-{capability}",
                capability=capability,
                user_selected=capability in {"target_window", "selected_file"},
                ttl_seconds=15.0,
                max_payload_bytes=(
                    image_payload_limit
                    if capability in {"screenshot", "target_window", "ocr"}
                    else 128 * 1024
                ),
            ),
            ElectronPerceptionCollector(capability),
        ))
    registry.register(AuthorizedHostPerceptionProvider(
        authorized_host_spec(
            name="desktop-ocr",
            capability="ocr",
            ttl_seconds=15.0,
            max_payload_bytes=128 * 1024,
        ),
        CallableHostPerceptionCollector(collect_authorized_ocr),
    ))
    return registry
