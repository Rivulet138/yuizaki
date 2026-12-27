from __future__ import annotations

import asyncio
import importlib
import json
import logging
import pkgutil
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from typing import Any

from ..agent.models import PluginSnapshot, PluginTraceRecord
from ..agent.tool_registry import ToolRegistry
from ..core.paths import data_dir_from_env
from ..system.settings_store import _atomic_write_text
from .base import AgentPlugin

activity_logger = logging.getLogger("yuizaki.activity")


class PluginManager:
    def __init__(self, store_file: str | Path | None = None) -> None:
        self.plugins: dict[str, AgentPlugin] = {}
        self._plugin_tools: dict[str, list[str]] = {}
        self._states: dict[str, dict[str, Any]] = {}
        self._trace: list[dict[str, Any]] = []
        self._trace_since_save = 0
        self._store_write_failed = False
        self._needs_cleanup: set[str] = set()
        self._registry: ToolRegistry | None = None
        self._loaded = False
        self._mutation_lock = asyncio.Lock()
        self._plugin_locks: dict[str, asyncio.Lock] = {}
        self._modules: dict[str, str] = {}
        self._store_file = Path(store_file) if store_file is not None else data_dir_from_env() / "agent_plugins.json"
        self._proactive_dispatch: Any | None = None
        self._load_store()
        for plugin_id, state in self._states.items():
            state["loaded"] = False
            if state.get("module"):
                self._modules[plugin_id] = str(state["module"])

    def set_proactive_dispatch(self, dispatcher: Any) -> None:
        self._proactive_dispatch = dispatcher

    def _load_store(self) -> None:
        try:
            if not self._store_file.exists():
                return
            data = json.loads(self._store_file.read_text(encoding="utf-8"))
            states = data.get("states") or {}
            trace = data.get("trace") or []
            if isinstance(states, dict):
                self._states = {str(key): value for key, value in states.items() if isinstance(value, dict)}
            if isinstance(trace, list):
                self._trace = trace[-200:]
        except (OSError, ValueError, TypeError, AttributeError):
            self._states = {}
            self._trace = []

    def _save_store(self) -> None:
        try:
            _atomic_write_text(
                self._store_file,
                json.dumps({"states": self._states, "trace": self._trace[-200:]}, ensure_ascii=False, indent=2),
            )
        except (OSError, ValueError, TypeError) as exc:
            if not self._store_write_failed:
                activity_logger.warning("插件状态暂时无法保存，当前会话继续运行，%s", exc)
            self._store_write_failed = True
            return
        if self._store_write_failed:
            activity_logger.info("插件状态保存已恢复")
        self._store_write_failed = False

    def _append_trace(self, plugin_id: str, hook: str, status: str, detail: str = "", *, persist: bool = False) -> None:
        self._trace.append({
            "timestamp": datetime.now().isoformat(),
            "plugin_id": plugin_id,
            "hook": hook,
            "status": status,
            "detail": detail,
        })
        self._trace = self._trace[-200:]
        self._trace_since_save += 1
        if persist or self._trace_since_save >= 20:
            self._save_store()
            self._trace_since_save = 0

    async def discover_and_load(self, registry: ToolRegistry) -> None:
        async with self._mutation_lock:
            self._registry = registry
            if self._loaded:
                return
            package = importlib.import_module("modules.agent_plugins")
            for module_info in pkgutil.iter_modules(package.__path__):
                if module_info.name in {"base", "manager"}:
                    continue
                await self._load_module(f"modules.agent_plugins.{module_info.name}")
            self._loaded = True
            self._save_store()

    def _record_error(self, plugin_id: str, hook: str, exc: Exception) -> None:
        detail = str(exc) or type(exc).__name__
        self._states[plugin_id]["error"] = f"{hook}: {detail}"
        self._states[plugin_id]["error_hook"] = hook
        self._append_trace(plugin_id, hook, "error", detail, persist=True)
        activity_logger.warning("插件 %s %s失败，%s", plugin_id, hook, detail)

    async def _load_module(self, module_name: str, *, reload_module: bool = False) -> str | None:
        plugin_id = next((key for key, value in self._modules.items() if value == module_name), module_name.rsplit(".", 1)[-1])
        previous_id = plugin_id
        failure_hook = "加载"
        try:
            module = importlib.import_module(module_name)
            if reload_module:
                module = importlib.reload(module)
            plugin_cls = getattr(module, "PLUGIN", None)
            if plugin_cls is None:
                if reload_module:
                    raise ValueError("插件模块未导出 PLUGIN")
                return None
            plugin_id = str(getattr(plugin_cls, "id", plugin_id))
            if reload_module and previous_id in self._states and plugin_id != previous_id:
                plugin_id = previous_id
                raise ValueError("重新加载时插件 ID 必须保持一致")
            if plugin_id in self._modules and self._modules[plugin_id] != module_name:
                conflicting_id = plugin_id
                plugin_id = module_name.rsplit(".", 1)[-1]
                raise ValueError(f"插件 ID 已被占用，{conflicting_id}")
            self._modules[plugin_id] = module_name
            state = self._states.setdefault(plugin_id, {"id": plugin_id, "enabled": True, "config": {}})
            state.update(loaded=False, module=module_name)
            plugin: AgentPlugin = plugin_cls()
            state.update(name=plugin.name, version=plugin.version, error=None)
            config = dict(plugin.default_config())
            if isinstance(state.get("config"), dict):
                config.update(state["config"])
            state["config_schema"] = plugin.get_config_schema()
            self.plugins[plugin_id] = plugin
            failure_hook = "配置校验"
            self._validate_config(plugin, config)
            failure_hook = "加载"
            plugin.config = deepcopy(config)
            state["config"] = config
            if state.get("enabled", True):
                await self._initialize(plugin_id)
            return plugin_id
        except Exception as exc:  # noqa: BLE001 - isolate plugin import and initialization failures.
            self._modules[plugin_id] = module_name
            self._states.setdefault(plugin_id, {"id": plugin_id, "enabled": True, "config": {}}).update(loaded=False, module=module_name)
            self._record_error(plugin_id, failure_hook, exc)
            return plugin_id

    @staticmethod
    def _validate_config(plugin: AgentPlugin, config: dict[str, Any]) -> None:
        # Reuse the tool argument schema validator for plugin field contracts.
        from ..agent.step_executor import StepExecutor

        StepExecutor._validate_schema(config, plugin.get_config_schema(), path="config")

    async def _initialize(self, plugin_id: str) -> None:
        plugin = self.plugins[plugin_id]
        state = self._states[plugin_id]
        if state.get("loaded"):
            return
        if self._registry is None:
            raise RuntimeError("插件工具注册表尚未就绪")
        config = state.get("config", {})
        self._validate_config(plugin, config)
        plugin.config = deepcopy(config)
        if plugin_id in self._needs_cleanup:
            await self._terminate(plugin_id)
        registered: list[str] = []
        try:
            self._needs_cleanup.add(plugin_id)
            await asyncio.wait_for(plugin.initialize({
                "tool_registry": self._registry,
                "proactive_dispatch": self._proactive_dispatch,
            }), timeout=plugin.lifecycle_timeout_seconds)
            tools = plugin.register_tools()
            names = [tool.name for tool in tools]
            if len(set(names)) != len(names) or any(self._registry.get(name) is not None for name in names):
                raise ValueError("插件工具名称重复或已被占用")
            for tool in tools:
                self._registry.register(tool)
                registered.append(tool.name)
            self._plugin_tools[plugin_id] = registered
            state.update(loaded=True, error=None)
            self._append_trace(plugin_id, "initialize", "ok")
            activity_logger.info("插件 %s 已启用", plugin.name)
        except BaseException:
            for name in registered:
                self._registry.unregister(name)
            self._plugin_tools[plugin_id] = []
            state["loaded"] = False
            try:
                await self._terminate(plugin_id)
            except Exception as exc:  # noqa: BLE001 - cleanup must preserve the original initialization error.
                activity_logger.warning("插件 %s 初始化清理失败，%s", plugin_id, exc)
            raise

    async def _terminate(self, plugin_id: str) -> None:
        state = self._states[plugin_id]
        for name in self._plugin_tools.pop(plugin_id, []):
            if self._registry is not None:
                self._registry.unregister(name)
        plugin = self.plugins.get(plugin_id)
        state["loaded"] = False
        if plugin is not None and plugin_id in self._needs_cleanup:
            await asyncio.wait_for(plugin.terminate(), timeout=plugin.lifecycle_timeout_seconds)
            self._needs_cleanup.discard(plugin_id)
            plugin._proactive_dispatcher = None

    def snapshot(self) -> dict[str, Any]:
        contribution_summary = [
            {
                "category": "ui",
                "count": 0,
                "items": [],
            },
            {
                "category": "capability",
                "count": sum(len(names) for names in self._plugin_tools.values()),
                "items": [name for names in self._plugin_tools.values() for name in names],
            },
            {
                "category": "event",
                "count": sum(1 for item in self._trace if str(item.get("hook") or "") in {"before_pipeline", "before_llm", "after_llm", "before_tool", "after_tool", "before_dispatch", "proactive_dispatch"}),
                "items": sorted({str(item.get("hook") or "") for item in self._trace if item.get("hook")}),
            },
            {
                "category": "policy",
                "count": sum(1 for state in self._states.values() if bool(state.get("config_schema") or state.get("config"))),
                "items": [str(state.get("id") or "") for state in self._states.values() if state.get("id")],
            },
        ]
        return {
            "plugins": [
                PluginSnapshot(
                    id=str(state.get("id") or plugin_id),
                    name=str(state.get("name") or plugin_id),
                    version=str(state.get("version") or "0.1.0"),
                    enabled=bool(state.get("enabled", True)),
                    loaded=bool(state.get("loaded", False)),
                    workspace_optional=bool(getattr(self.plugins.get(plugin_id), "workspace_optional", False)),
                    error=state.get("error"),
                    config=state.get("config") if isinstance(state.get("config"), dict) else None,
                    config_schema=state.get("config_schema") or {"type": "object", "properties": {}},
                ).to_dict()
                for plugin_id, state in self._states.items()
            ],
            "trace": [
                PluginTraceRecord(
                    timestamp=str(item.get("timestamp") or ""),
                    plugin_id=str(item.get("plugin_id") or ""),
                    hook=str(item.get("hook") or ""),
                    status=str(item.get("status") or ""),
                    detail=str(item.get("detail") or ""),
                ).to_dict()
                for item in self._trace[-100:]
            ],
            "contributionSummary": contribution_summary,
        }

    async def set_enabled(self, plugin_id: str, enabled: bool) -> dict[str, Any] | None:
        async with self._mutation_lock:
            state = self._states.get(plugin_id)
            if state is None:
                return None
            async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
                try:
                    if enabled:
                        if plugin_id not in self.plugins:
                            await self._load_module(self._modules[plugin_id], reload_module=True)
                        if plugin_id not in self.plugins:
                            raise RuntimeError(state.get("error") or "插件加载失败")
                        await self._initialize(plugin_id)
                        state["enabled"] = True
                    else:
                        state["enabled"] = False
                        await self._terminate(plugin_id)
                        activity_logger.info("插件 %s 已停用", state.get("name", plugin_id))
                    state["error"] = None
                    self._append_trace(plugin_id, "toggle", "enabled" if enabled else "disabled", persist=True)
                except Exception as exc:
                    self._record_error(plugin_id, "启用" if enabled else "停用", exc)
                    raise
            return state

    async def unload(self, plugin_id: str) -> dict[str, Any] | None:
        async with self._mutation_lock:
            state = self._states.get(plugin_id)
            if state is None:
                return None
            async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
                state["enabled"] = False
                try:
                    await self._terminate(plugin_id)
                    self.plugins.pop(plugin_id, None)
                    state["error"] = None
                    self._append_trace(plugin_id, "unload", "ok", persist=True)
                    activity_logger.info("插件 %s 已卸载", state.get("name", plugin_id))
                except Exception as exc:
                    self._record_error(plugin_id, "卸载", exc)
                    raise
            return state

    async def reload(self, plugin_id: str) -> dict[str, Any] | None:
        async with self._mutation_lock:
            state = self._states.get(plugin_id)
            if state is None:
                return None
            async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
                try:
                    await self._terminate(plugin_id)
                    self.plugins.pop(plugin_id, None)
                    await self._load_module(self._modules[plugin_id], reload_module=True)
                    self._save_store()
                    if state.get("error"):
                        raise RuntimeError(state["error"])
                    activity_logger.info("插件 %s 已重新加载", state.get("name", plugin_id))
                except Exception as exc:
                    self._record_error(plugin_id, "重载", exc)
                    raise
            return state

    async def shutdown(self) -> None:
        async with self._mutation_lock:
            for plugin_id in list(self.plugins):
                async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
                    try:
                        await self._terminate(plugin_id)
                    except Exception as exc:  # noqa: BLE001 - continue shutting down the remaining plugins.
                        self._record_error(plugin_id, "退出清理", exc)
            self._loaded = False
            self._save_store()

    async def update_config(self, plugin_id: str, config: dict[str, Any]) -> dict[str, Any] | None:
        async with self._mutation_lock:
            state = self._states.get(plugin_id)
            plugin = self.plugins.get(plugin_id)
            if state is None:
                return None
            if plugin is None:
                raise ValueError("插件加载失败，请先重新加载插件")
            async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
                previous = deepcopy(plugin.config)
                previous_state_config = deepcopy(state.get("config", {}))
                validating_config = True
                try:
                    self._validate_config(plugin, config)
                    validating_config = False
                    updated = await asyncio.wait_for(plugin.on_config_updated(deepcopy(config)), timeout=plugin.hook_timeout_seconds)
                    updated = updated if isinstance(updated, dict) else config
                    validating_config = True
                    self._validate_config(plugin, updated)
                    validating_config = False
                    plugin.config = deepcopy(updated)
                    state["config"] = deepcopy(updated)
                    if state.get("error_hook") == "配置校验":
                        state.update(error=None, error_hook=None)
                    self._save_store()
                except BaseException as exc:
                    plugin.config = previous
                    state["config"] = previous_state_config
                    if isinstance(exc, Exception):
                        self._record_error(plugin_id, "配置校验" if validating_config else "配置更新", exc)
                    raise
                self._append_trace(plugin_id, "config_update", "ok")
                activity_logger.info("插件 %s 配置已更新", plugin.name)
            return state

    async def _invoke_hook(self, plugin_id: str, plugin: AgentPlugin, hook: str, *args: Any) -> Any:
        async with self._plugin_locks.setdefault(plugin_id, asyncio.Lock()):
            state = self._states.get(plugin_id, {})
            if not state.get("enabled", True) or not state.get("loaded") or self.plugins.get(plugin_id) is not plugin:
                return args[1] if hook == "before_tool" else args[0]
            context_index = {"before_tool": 2, "after_tool": 3, "after_llm": 1, "before_dispatch": 1}.get(hook, 0)
            ctx = args[context_index]
            selected = getattr(ctx, "extra", {}).get("workspace_plugin_preset")
            if plugin.workspace_optional and isinstance(selected, list) and plugin_id not in selected:
                return args[1] if hook == "before_tool" else args[0]
            try:
                result = await asyncio.wait_for(getattr(plugin, hook)(*args), timeout=plugin.hook_timeout_seconds)
                if hook == "before_tool" and not isinstance(result, dict):
                    raise ValueError("工具前置钩子必须返回参数对象")
                if state.get("error_hook") == hook:
                    state.update(error=None, error_hook=None)
                self._append_trace(plugin_id, hook, "ok")
                return result
            except Exception as exc:
                self._record_error(plugin_id, hook, exc)
                if hook in {"before_pipeline", "before_llm"} and hook in plugin.non_blocking_hooks:
                    return args[0]
                # Hooks may enforce permissions or redact output. Stop this
                # operation on failure so their policy is never bypassed.
                raise RuntimeError(f"插件 {plugin_id} 的 {hook} 执行失败，{str(exc) or type(exc).__name__}") from exc

    async def before_pipeline(self, ctx: Any) -> Any:
        for plugin_id, plugin in list(self.plugins.items()):
            ctx = await self._invoke_hook(plugin_id, plugin, "before_pipeline", ctx)
        return ctx

    async def before_llm(self, ctx: Any) -> Any:
        for plugin_id, plugin in list(self.plugins.items()):
            ctx = await self._invoke_hook(plugin_id, plugin, "before_llm", ctx)
        return ctx

    async def after_llm(self, result: Any, ctx: Any) -> Any:
        for plugin_id, plugin in list(self.plugins.items()):
            result = await self._invoke_hook(plugin_id, plugin, "after_llm", result, ctx)
        return result

    async def before_tool(self, tool_name: str, args: dict[str, Any], ctx: Any = None) -> dict[str, Any]:
        if tool_name in self.excluded_workspace_tools(ctx):
            raise RuntimeError(f"当前工作区已停用工具 {tool_name} 所属插件")
        for plugin_id, plugin in list(self.plugins.items()):
            args = await self._invoke_hook(plugin_id, plugin, "before_tool", tool_name, args, ctx)
        return args

    def excluded_workspace_tools(self, ctx: Any) -> set[str]:
        selected = getattr(ctx, "extra", {}).get("workspace_plugin_preset")
        if not isinstance(selected, list):
            return set()
        return {
            name
            for plugin_id, plugin in self.plugins.items()
            if plugin.workspace_optional and plugin_id not in selected
            for name in self._plugin_tools.get(plugin_id, [])
        }

    async def after_tool(self, result: Any, tool_name: str, args: dict[str, Any], ctx: Any = None) -> Any:
        for plugin_id, plugin in list(self.plugins.items()):
            result = await self._invoke_hook(plugin_id, plugin, "after_tool", result, tool_name, args, ctx)
        return result

    async def before_dispatch(self, result: Any, ctx: Any) -> Any:
        for plugin_id, plugin in list(self.plugins.items()):
            result = await self._invoke_hook(plugin_id, plugin, "before_dispatch", result, ctx)
        return result

    async def dispatch_proactive_message(
        self,
        *,
        plugin_id: str,
        message: str,
        session_id: str = "plugin-proactive",
        sid: str | None = None,
        pet_control_context: dict[str, Any] | None = None,
        source: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> Any:
        plugin = self.plugins.get(plugin_id)
        if plugin is None or not self._states.get(plugin_id, {}).get("loaded"):
            raise RuntimeError(f"plugin not loaded: {plugin_id}")
        if not self._states.get(plugin_id, {}).get("enabled", True):
            raise RuntimeError(f"plugin disabled: {plugin_id}")
        if not self._proactive_dispatch:
            raise RuntimeError("proactive dispatcher not configured")
        result = await self._proactive_dispatch(
            plugin_id=plugin_id,
            message=message,
            session_id=session_id,
            sid=sid,
            pet_control_context=pet_control_context,
            source=source,
            metadata=metadata,
        )
        self._append_trace(plugin_id, "proactive_dispatch", "ok", str(source or "plugin"))
        return result
