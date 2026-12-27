"""Focused behavior locks for MCP configuration and builtin presets."""

import pytest
from modules.agent.mcp_manager import MCPManager, MCPServerPreset


@pytest.mark.parametrize(
    ("template", "expected"),
    [
        ("Bearer {env:MCP_CONFIG_TOKEN}", ("Bearer secret", [])),
        ("{env:MCP_CONFIG_ABSENT|9222}", ("9222", [])),
        ("{env:MCP_CONFIG_ABSENT}/{env:MCP_CONFIG_ABSENT}", ("/", ["MCP_CONFIG_ABSENT"] * 2)),
        ("{env:MCP_CONFIG_EMPTY|fallback}", ("fallback", [])),
        ("{env:invalid-key}", ("{env:invalid-key}", [])),
    ],
)
def test_template_resolution(template, expected, monkeypatch):
    monkeypatch.setenv("MCP_CONFIG_TOKEN", "secret")
    monkeypatch.setenv("MCP_CONFIG_EMPTY", "")
    monkeypatch.delenv("MCP_CONFIG_ABSENT", raising=False)
    manager = object.__new__(MCPManager)
    assert manager._resolve_template_value(template) == expected


def test_mapping_filters_missing_values_without_mutating_templates(monkeypatch):
    monkeypatch.delenv("MCP_CONFIG_ABSENT", raising=False)
    manager = object.__new__(MCPManager)
    mapping = {" Port ": "{env:MCP_CONFIG_ABSENT|9222}", "Auth": "Bearer {env:MCP_CONFIG_ABSENT}", "": "value", "blank": "  "}
    assert manager._resolved_mapping(mapping) == {"Port": "9222"}
    assert mapping[" Port "] == "{env:MCP_CONFIG_ABSENT|9222}"
    assert manager._resolved_mapping(None) == {}


def test_preset_projection_redacts_secrets_and_copies_mutable_config():
    preset = MCPServerPreset(
        id="private", name="Private", description="Private MCP", category="test", transport="stdio",
        base_url="https://user:secret@example.test/mcp?token=hidden#fragment",
        args=["--stdio"], env={"TOKEN": "secret"}, headers={"Authorization": "secret"},
    )
    public = preset.to_dict()
    assert public["env_keys"] == ["TOKEN"]
    assert public["header_keys"] == ["Authorization"]
    assert "secret" not in repr(public) and "hidden" not in repr(public)
    config = preset.to_server_config()
    config.args.append("changed")
    config.env["TOKEN"] = "changed"
    config.headers.clear()
    public["args"].clear()
    assert preset.args == ["--stdio"]
    assert preset.env == {"TOKEN": "secret"}
    assert preset.headers == {"Authorization": "secret"}
    assert config.base_url == preset.base_url


def test_builtin_catalog_uses_current_environment_and_returns_fresh_configs(tmp_path, monkeypatch):
    monkeypatch.setenv("YUIZAKI_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("YUIZAKI_MCP_GITHUB_URL", " https://example.test/mcp/ ")
    monkeypatch.setenv("YUIZAKI_MCP_FIRECRAWL_COMMAND", " custom-firecrawl ")
    monkeypatch.setenv("YUIZAKI_MCP_NOTION_URL", " https://notion.example/mcp/ ")
    manager = object.__new__(MCPManager)
    presets = {item.id: item for item in manager._preset_definitions()}
    assert list(presets) == [
        "memory_graph", "simple_memory", "notion_remote", "todoist_remote", "yuizaki_sqlite_ro",
        "chrome_devtools", "edge_devtools", "playwright_mcp", "deepwiki", "firecrawl",
        "context7", "github", "grep_app", "websearch",
    ]
    assert all(not item.enabled for item in presets.values())
    assert presets["memory_graph"].env == {"MEMORY_FILE_PATH": str(tmp_path / "mcp_memory_graph.jsonl")}
    assert presets["yuizaki_sqlite_ro"].args == [
        "-y", "@berthojoris/mcp-sqlite-server", f"sqlite:///{(tmp_path / 'chat.db').as_posix()}", "list,read",
    ]
    assert presets["github"].base_url == "https://example.test/mcp"
    assert presets["notion_remote"].base_url == "https://notion.example/mcp"
    assert presets["firecrawl"].command == "custom-firecrawl"
    assert presets["github"].headers == {"Authorization": "Bearer {env:GITHUB_PERSONAL_ACCESS_TOKEN}"}
    presets["memory_graph"].args.clear()
    monkeypatch.setenv("YUIZAKI_MCP_FIRECRAWL_COMMAND", "next-firecrawl")
    fresh = {item.id: item for item in manager._preset_definitions()}
    assert fresh["memory_graph"].args == ["-y", "@modelcontextprotocol/server-memory"]
    assert fresh["firecrawl"].command == "next-firecrawl"


def test_browser_endpoint_alias_priority_and_path_resolution(monkeypatch):
    monkeypatch.setenv("YUIZAKI_BROWSER_MCP_URL", " https://browser.example/mcp/// ")
    monkeypatch.setenv("YUIZAKI_MCP_PLAYWRIGHT_URL", "https://legacy.example/mcp")
    monkeypatch.setenv("YUIZAKI_MCP_CHROME_DEVTOOLS_COMMAND", " custom-chrome ")
    assert MCPManager._browser_mcp_url_from_env() == "https://browser.example/mcp"
    assert MCPManager._command_from_env("YUIZAKI_MCP_CHROME_DEVTOOLS_COMMAND", "chrome-devtools-mcp") == "custom-chrome"
    assert MCPManager._url_from_env("YUIZAKI_MCP_UNSET_URL", "https://default.example/mcp/") == "https://default.example/mcp"

    monkeypatch.delenv("YUIZAKI_BROWSER_MCP_URL")
    assert MCPManager._browser_mcp_url_from_env() == "https://legacy.example/mcp"

    monkeypatch.delenv("YUIZAKI_MCP_PLAYWRIGHT_URL")
    assert MCPManager._browser_mcp_url_from_env() == ""
