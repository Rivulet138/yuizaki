from __future__ import annotations

import json
from pathlib import Path

import pytest
from _onebot_test_support import TurnService, _client, _registry
from modules.system.message_connectors import (
    MessageConnectorError,
    MessageConnectorRegistry,
)

DEFAULTS = {
    "mentionRequired": True,
    "prefixes": [],
    "allowedUsers": [],
    "allowedGroups": [],
    "ratePerMinute": 10,
    "maxConcurrent": 2,
}


def test_config_defaults_normalize_persist_and_snapshots_are_detached(tmp_path: Path) -> None:
    path = tmp_path / "connectors.json"
    registry = MessageConnectorRegistry(state_path=path, env={})
    assert DEFAULTS.items() <= registry.config_snapshot("qq").items()
    values = {"mentionRequired": False, "prefixes": [" 小崎 ", "小崎"],
              "allowedUsers": [" 42 "], "allowedGroups": ["7", "7"],
              "ratePerMinute": 3, "maxConcurrent": 1}
    registry.update_config("qq", values)
    expected = {**values, "prefixes": ["小崎"], "allowedUsers": ["42"], "allowedGroups": ["7"]}
    snapshot = registry.config_snapshot("qq")
    assert expected.items() <= snapshot.items()
    snapshot["prefixes"].append("other")
    assert registry.config_snapshot("qq")["prefixes"] == ["小崎"]
    stored = json.loads(path.read_text(encoding="utf-8"))["connectors"]["qq"]
    assert expected.items() <= stored.items()
    assert expected.items() <= MessageConnectorRegistry(state_path=path, env={}).config_snapshot("qq").items()


@pytest.mark.parametrize("field,value", [
    ("mentionRequired", "false"), ("mentionRequired", 1), ("mentionRequired", None),
    ("prefixes", "hi"), ("prefixes", [1]), ("prefixes", [""]),
    ("allowedUsers", "42"), ("allowedUsers", [42]), ("allowedUsers", [" "]),
    ("allowedGroups", {}), ("allowedGroups", [True]),
    ("ratePerMinute", True), ("ratePerMinute", 0), ("ratePerMinute", -1),
    ("ratePerMinute", "10"), ("ratePerMinute", 1.5),
    ("maxConcurrent", False), ("maxConcurrent", 0), ("maxConcurrent", None),
])
@pytest.mark.asyncio
async def test_config_types_are_rejected_atomically_by_registry_and_api(field, value) -> None:
    registry = _registry()
    before = registry.config_snapshot("qq")
    with pytest.raises(MessageConnectorError):
        registry.update_config("qq", {field: value})
    async with _client(registry, TurnService()) as client:
        response = await client.put("/api/system/connectors/qq/config", json={field: value})
    assert response.status_code == 422
    assert registry.config_snapshot("qq") == before


@pytest.mark.asyncio
async def test_config_put_whitelists_new_fields_and_get_includes_them() -> None:
    async with _client(_registry(), TurnService()) as client:
        values = {**DEFAULTS, "prefixes": ["小崎"], "ratePerMinute": 4}
        response = await client.put("/api/system/connectors/qq/config", json=values)
        assert response.status_code == 200
        assert values.items() <= response.json()["config"].items()
        snapshot = await client.get("/api/system/connectors/qq/config")
        assert values.items() <= snapshot.json().items()
        invalid = await client.put("/api/system/connectors/qq/config", json={"madeUp": True})
        assert invalid.status_code == 422
