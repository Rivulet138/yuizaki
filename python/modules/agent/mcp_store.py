"""Vault-backed persistence and local pointer lifecycle for MCPManager."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from importlib import import_module
from typing import Any
from urllib.parse import urlsplit

from ..tools.mcp_bridge import MCPToolError


def _manager_compat(name: str) -> Any:
    """Resolve legacy manager-module patch points at the original call site."""
    manager_module = import_module(f"{__package__}.mcp_manager")
    return getattr(manager_module, name)


def _coerce_pointer_generation(value: Any) -> int:
    """Read the pointer CAS token; a missing or malformed value means 0."""
    try:
        generation = int(value)
    except (TypeError, ValueError):
        return 0
    return max(generation, 0)


class MCPStoreMixin:
    """Persist MCP configuration through the manager's vault and pointer state."""

    def _vault_configured(self) -> bool:
        if not self._vault_url or not self._vault_token:
            return False
        try:
            parsed = urlsplit(self._vault_url)
            return (
                parsed.scheme == "http"
                and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
                and not parsed.username
                and not parsed.password
                and not parsed.query
                and not parsed.fragment
            )
        except ValueError:
            return False

    def _vault_request(self, operation: str, *, document: str | None = None, reference: str | None = None) -> dict[str, Any]:
        if not self._vault_configured():
            raise MCPToolError("mcp_error:vault_unavailable")
        payload: dict[str, Any] = {"operation": operation, "namespace": self._vault_namespace}
        if document is not None:
            payload["document"] = document
        if reference is not None:
            payload["reference"] = reference
        try:
            with _manager_compat("httpx").Client(timeout=5.0, trust_env=False) as client:
                response = client.post(
                    self._vault_url,
                    json=payload,
                    headers={"Authorization": f"Bearer {self._vault_token}"},
                )
            if response.status_code != 200:
                raise MCPToolError("mcp_error:vault_unavailable")
            result = response.json()
            if not isinstance(result, dict) or result.get("ok") is not True:
                raise MCPToolError("mcp_error:vault_unavailable")
            return result
        except MCPToolError:
            raise
        except Exception:  # noqa: BLE001 - retain the existing sanitized error boundary
            raise MCPToolError("mcp_error:vault_unavailable") from None

    def _vault_read(self, reference: str) -> dict[str, Any]:
        result = self._vault_request("read", reference=reference)
        document = result.get("document")
        if not isinstance(document, str):
            raise MCPToolError("mcp_error:vault_corrupt")
        try:
            parsed = _manager_compat("json").loads(document)
        except (TypeError, ValueError):
            raise MCPToolError("mcp_error:vault_corrupt") from None
        if not isinstance(parsed, dict) or not isinstance(parsed.get("servers"), dict):
            raise MCPToolError("mcp_error:vault_corrupt")
        return parsed

    def _canonical_store_payload(self) -> dict[str, Any]:
        return {
            **{key: value for key, value in self._store_metadata.items() if key != "vault_ref"},
            "servers": {name: server.__dict__ for name, server in self.servers.items()},
        }

    def _current_pointer_generation(self) -> int | None:
        try:
            raw = _manager_compat("json").loads(self._store_file.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return 0
        except (OSError, _manager_compat("json").JSONDecodeError):
            # Unreadable pointer: fail closed instead of overwriting a file
            # another process may be repairing right now.
            return None
        if not isinstance(raw, dict):
            return None
        return _coerce_pointer_generation(raw.get("generation"))

    def _write_pointer_locked(self, payload: dict[str, Any]) -> None:
        """Write the pointer only if nobody else advanced it since we loaded.

        Two supervised backends (or a backend plus a maintenance script) can
        share one pointer file. A writer that lost that race must not replace
        the document the winner already published.
        """
        current_generation = self._current_pointer_generation()
        if current_generation != self._pointer_generation:
            if self._vault_configured():
                # Force a reload on the next access so the loser rebases onto
                # whatever the winner stored.
                self._store_pending = True
                self._vault_error = "mcp_error:vault_pointer_conflict"
            raise MCPToolError("mcp_error:vault_pointer_conflict")
        next_generation = self._pointer_generation + 1
        body = {**payload, "generation": next_generation}
        self._store_file.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._store_file.with_name(f"{self._store_file.name}.{_manager_compat("os").getpid()}.tmp")
        try:
            temporary.write_text(_manager_compat("json").dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
            _manager_compat("os").replace(temporary, self._store_file)
        except Exception:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        self._pointer_generation = next_generation

    @contextmanager
    def _store_transaction(self) -> Iterator[None]:
        """Hold the in-process and cross-process store lock for one cycle."""
        with self._store_lock:
            if self._store_transaction_depth == 0:
                with _manager_compat("exclusive_file_lock")(self._pointer_lock_path):
                    self._store_transaction_depth += 1
                    try:
                        yield
                    finally:
                        self._store_transaction_depth -= 1
                return
            self._store_transaction_depth += 1
            try:
                yield
            finally:
                self._store_transaction_depth -= 1

    def _ensure_store_ready(self) -> None:
        """Retry a vault-backed store load once the secret vault is reachable.

        A supervised launch starts Python before the Electron control server
        that hosts the MCP vault. The first load then fails closed; retrying on
        first use keeps one shared vault instead of silently falling back to a
        second, divergent plaintext store.
        """
        if not self._store_pending:
            return
        now = _manager_compat("monotonic")()
        with self._store_retry_lock:
            if not self._store_pending or now < self._store_retry_at:
                return
            self._store_retry_at = now + _manager_compat("MCP_STORE_RETRY_SECONDS")
            self._load_store()
        if not self._store_pending and self._registry is not None:
            # Recovery happens after register_tools ran with an empty server
            # view; re-sync so already-connected servers expose their tools.
            for name in list(self.servers):
                try:
                    self._sync_server_tools(name)
                except Exception:  # noqa: BLE001 - retain the existing sanitized error boundary
                    _manager_compat("logger").warning("MCP tool re-sync failed for %s after store recovery", name, exc_info=True)

    def _quarantine_store_pointer(self, exc: BaseException) -> bool:
        """Move an unreadable pointer file aside so recovery can proceed."""
        backup = self._store_file.with_name(
            f"{self._store_file.name}.corrupt-{_manager_compat("datetime").now().strftime('%Y%m%dT%H%M%S')}"
        )
        try:
            _manager_compat("os").replace(self._store_file, backup)
            _manager_compat("logger").warning(
                "Quarantined corrupt MCP vault pointer at %s (%s); the store will be re-initialized",
                backup,
                _manager_compat("_safe_exception_code")(exc),
            )
            return True
        except OSError:
            _manager_compat("logger").warning("Could not quarantine corrupt MCP vault pointer at %s", self._store_file)
            return False

    def _load_store(self) -> None:
        with self._store_transaction():
            self._load_store_locked()

    def _load_store_locked(self) -> None:
        default_servers = self._builtin_server_configs()
        self.servers = default_servers
        # This attempt owns the pending state; _save_store must be allowed to
        # run once the vault document has been read successfully.
        self._store_pending = False
        try:
            if not self._store_file.exists():
                if self._vault_configured():
                    result = self._vault_request("hasDocuments")
                    if result.get("hasDocuments") is not False:
                        self._store_pending = True
                        self._vault_error = "mcp_error:vault_pointer_missing"
                        self.servers = {}
                        self._store_retry_at = _manager_compat("monotonic")() + _manager_compat("MCP_STORE_RETRY_SECONDS")
                        return
                self._store_metadata["builtin_preset_version"] = _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION")
                self._save_store_locked()
                return
            try:
                raw_data = _manager_compat("json").loads(self._store_file.read_text(encoding="utf-8"))
            except (OSError, _manager_compat("json").JSONDecodeError) as exc:
                # Keep a corrupt pointer for manual recovery; never replace it
                # with built-in defaults while a vault is configured.
                if self._vault_configured():
                    self._vault_error = _manager_compat("_safe_exception_code")(exc)
                    self._store_pending = True
                    self.servers = {}
                    self._store_retry_at = _manager_compat("monotonic")() + _manager_compat("MCP_STORE_RETRY_SECONDS")
                    return
                raise
            if not isinstance(raw_data, dict):
                raise ValueError("invalid_store")  # noqa: TRY004 - preserve the existing store error path
            data = raw_data
            self._pointer_generation = _coerce_pointer_generation(raw_data.get("generation"))
            vault_ref = raw_data.get("vault_ref")
            if vault_ref is not None:
                if not self._vault_configured() or not isinstance(vault_ref, dict):
                    raise MCPToolError("mcp_error:vault_unavailable")
                reference = vault_ref.get("reference")
                namespace = vault_ref.get("namespace")
                if namespace != self._vault_namespace or not isinstance(reference, str):
                    raise MCPToolError("mcp_error:vault_corrupt")
                self._vault_reference = reference
                data = self._vault_read(reference)
            if not isinstance(data, dict):
                raise ValueError("invalid_store")  # noqa: TRY004 - preserve the existing store error path
            self._store_metadata = {key: value for key, value in data.items() if key != "servers"}
            # The generation belongs to the local pointer, never to the shared
            # vault document.
            self._store_metadata.pop("generation", None)
            servers = data.get("servers") or {}
            if not isinstance(servers, dict):
                raise ValueError("invalid_servers")  # noqa: TRY004 - preserve the existing store error path
            self.servers = {
                name: server
                for name, payload in servers.items()
                if (server := self._coerce_server_config(name, payload)) is not None
            }
            store_changed = self._migrate_legacy_browser_mcp_default()
            try:
                stored_builtin_version = int(self._store_metadata.get("builtin_preset_version") or 0)
            except (TypeError, ValueError):
                stored_builtin_version = 0
            if stored_builtin_version < _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION"):
                changed = self._merge_builtin_server_configs()
                self._store_metadata["builtin_preset_version"] = _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION")
                store_changed = store_changed or changed or stored_builtin_version != _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION")
            if self._vault_configured() and self._vault_reference is None or store_changed:
                self._save_store_locked()
            self._store_pending = False
        except Exception as exc:  # noqa: BLE001 - retain the existing fail-closed load boundary
            self._vault_error = _manager_compat("_safe_exception_code")(exc)
            _manager_compat("logger").warning("MCP server store load failed (%s)", self._vault_error)
            if self._vault_configured():
                # Keep an empty view until the vault answers; saving defaults
                # over a vault-backed store would destroy the shared config.
                self.servers = {}
                self._store_pending = True
                self._store_retry_at = _manager_compat("monotonic")() + _manager_compat("MCP_STORE_RETRY_SECONDS")
            else:
                self.servers = default_servers
                self._store_metadata["builtin_preset_version"] = _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION")

    def _save_store(self) -> None:
        with self._store_transaction():
            self._save_store_locked()

    def _save_store_locked(self) -> None:
        if self._store_pending:
            raise MCPToolError("mcp_error:store_pending")
        document = _manager_compat("json").dumps(self._canonical_store_payload(), ensure_ascii=False, separators=(",", ":"))
        if self._vault_configured():
            old_reference = self._vault_reference
            result = self._vault_request("store", document=document)
            new_reference = result.get("reference")
            if not isinstance(new_reference, str):
                raise MCPToolError("mcp_error:vault_corrupt")
            try:
                self._write_pointer_locked({
                    "version": _manager_compat("MCP_VAULT_REF_VERSION"),
                    "builtin_preset_version": self._store_metadata.get("builtin_preset_version", _manager_compat("MCP_BUILTIN_PRESET_STORE_VERSION")),
                    "vault_ref": {"namespace": self._vault_namespace, "reference": new_reference},
                })
            except MCPToolError:
                # Another process advanced the pointer first; drop the
                # document we just stored so the vault keeps one owner.
                try:
                    self._vault_request("prune", reference=new_reference)
                except MCPToolError:
                    _manager_compat("logger").warning("MCP vault unreferenced document cleanup failed")
                raise
            self._vault_reference = new_reference
            self._vault_error = None
            if old_reference and old_reference != new_reference:
                try:
                    self._vault_request("prune", reference=old_reference)
                except MCPToolError:
                    _manager_compat("logger").warning("MCP vault old reference cleanup failed")
            return
        self._write_pointer_locked(self._canonical_store_payload())
