from __future__ import annotations

from types import SimpleNamespace

from modules.system.dynamic_config import DynamicConfigManager
from modules.system.settings_api import SettingsAPI
from modules.system.settings_history_store import SettingsHistoryStore
from modules.system.settings_schema import PersistedSettingsSchema
from modules.system.settings_store import SettingsStore


def make_api(tmp_path, reload=None):
    store = SettingsStore(tmp_path / "settings.json")
    defaults = PersistedSettingsSchema().model_dump()
    store.replace(defaults)
    config = SimpleNamespace(**{key: SimpleNamespace(**value) for key, value in defaults.items() if isinstance(value, dict)})
    return SettingsAPI(
        store, DynamicConfigManager(), config=config,
        reload_runtime_services=reload,
        settings_history_store=SettingsHistoryStore(tmp_path / "history.json"),
    ), store
