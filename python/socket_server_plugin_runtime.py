"""Plugin and MCP bridge lifecycle for the Socket.IO desktop runtime."""
from __future__ import annotations

import asyncio
import logging

from modules.agent import fetch_plugin_snapshot, register_plugin_tools

logger = logging.getLogger("socket-server")


class SocketPluginRuntimeMixin:
    def _schedule_socket_tool_bridge_refresh(self) -> None:
        task = self._plugin_refresh_task
        if task is not None and not task.done():
            return
        self._plugin_refresh_task = asyncio.create_task(
            self._refresh_socket_tool_bridge(),
            name="socket-tool-bridge-refresh",
        )
        self._plugin_refresh_task.add_done_callback(self._log_socket_tool_bridge_refresh_failure)

    def _log_socket_tool_bridge_refresh_failure(self, task: asyncio.Task[None]) -> None:
        try:
            task.result()
        except asyncio.CancelledError:
            return
        except Exception:
            logger.exception("[SIO] socket tool bridge refresh task failed")

    async def ensure_plugins_loaded(self) -> None:
        """Load agent plugins once, regardless of transport or client presence."""
        async with self._plugin_init_lock:
            if self._plugins_initialized:
                return
            await self.plugin_manager.discover_and_load(self.tool_registry)
            self._plugins_initialized = True

    async def _refresh_socket_tool_bridge(self) -> None:
        async with self._plugin_init_lock:
            try:
                await self.mcp_manager.refresh_status()
                snapshot = await fetch_plugin_snapshot()
                register_plugin_tools(self.tool_registry, snapshot)
            except Exception as exc:  # noqa: BLE001
                logger.debug("[SIO] plugin tool bridge refresh failed: %s", exc)

            if not self._plugins_initialized:
                await self.plugin_manager.discover_and_load(self.tool_registry)
                self._plugins_initialized = True
            # The scheduler is idempotent and must start even when plugins were
            # already loaded during startup.
            await self.scheduler.start()
