"""Short-lived, explicitly invoked OBS WebSocket v5 adapter."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, cast
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import uuid4

try:  # websocket-client remains optional until OBS is configured.
    import websocket as _websocket  # pyright: ignore[reportMissingImports]
except ImportError:  # pragma: no cover - depends on the host installation
    _websocket = None


def _encode_json(value: Mapping[str, Any]) -> str:
    import json

    return json.dumps(value, separators=(",", ":"))

def _decode_json(value: Any) -> dict[str, Any]:
    import json

    decoded = json.loads(value.decode() if isinstance(value, bytes) else value)
    if not isinstance(decoded, dict):
        raise TypeError("OBS response must be an object")
    return decoded

class ObsWebSocketAdapter:
    """Short-lived OBS WebSocket v5 adapter for probes and explicit actions.

    The adapter never opens a connection automatically or stores credentials.
    Each probe/action performs a fresh authenticated request and closes the
    socket; only ``StreamRuntime.execute`` can invoke state-changing methods.
    """

    def __init__(self, endpoint: str | None, password: str | None = None, *, timeout: float = 2.0) -> None:
        self.endpoint = endpoint.strip() if isinstance(endpoint, str) else ""
        self._password = password or ""
        self.timeout = max(0.1, min(float(timeout), 10.0))

    @property
    def configured(self) -> bool:
        return bool(self.endpoint)

    @staticmethod
    def _safe_endpoint(endpoint: str) -> str:
        """Redact URL credentials before exposing an endpoint in diagnostics."""
        try:
            parsed = urlsplit(endpoint)
            host = parsed.hostname or ""
            if parsed.port:
                host = f"{host}:{parsed.port}"
            netloc = f"***@{host}" if parsed.username or parsed.password else host
            query = [
                (key, "***" if key.lower() in {"password", "pass", "token", "secret"} else value)
                for key, value in parse_qsl(parsed.query, keep_blank_values=True)
            ]
            return urlunsplit((parsed.scheme, netloc, parsed.path, urlencode(query), ""))
        except (TypeError, ValueError):
            return "<redacted>"

    @staticmethod
    def _authentication(password: str, hello: Mapping[str, Any]) -> str | None:
        auth = hello.get("authentication")
        if not password or not isinstance(auth, Mapping):
            return None
        import base64
        import hashlib

        salt = str(auth.get("salt") or "")
        challenge = str(auth.get("challenge") or "")
        if not salt or not challenge:
            return None
        secret = base64.b64encode(hashlib.sha256((password + salt).encode()).digest()).decode()
        return base64.b64encode(hashlib.sha256((secret + challenge).encode()).digest()).decode()

    def probe(self) -> dict[str, Any]:
        if not self.endpoint:
            return {"status": "unconfigured", "adapter": "obs-websocket", "readOnly": True}
        if _websocket is None:
            return {
                "status": "dependency_missing",
                "code": "websocket_client_missing",
                "adapter": "obs-websocket",
                "readOnly": True,
                "endpoint": self._safe_endpoint(self.endpoint),
            }
        socket = None
        try:
            socket = _websocket.create_connection(self.endpoint, timeout=self.timeout)
            hello = _decode_json(socket.recv())
            if hello.get("op") != 0:
                return {"status": "protocol_error", "code": "obs_hello_missing", "adapter": "obs-websocket", "readOnly": True}
            identify: dict[str, Any] = {"op": 1, "d": {"rpcVersion": 1}}
            hello_data_raw = hello.get("d")
            hello_data = dict(hello_data_raw) if isinstance(hello_data_raw, Mapping) else {}
            auth = self._authentication(self._password, cast(Mapping[str, Any], hello_data))
            if auth:
                identify["d"]["authentication"] = auth
            socket.send(_encode_json(identify))
            identified = _decode_json(socket.recv())
            if identified.get("op") != 2:
                return {"status": "protocol_error", "code": "obs_identify_failed", "adapter": "obs-websocket", "readOnly": True}
            request_id = uuid4().hex
            socket.send(_encode_json({"op": 6, "d": {"requestType": "GetVersion", "requestId": request_id}}))
            response = _decode_json(socket.recv())
            if response.get("op") != 7:
                raise RuntimeError("OBS request response was not received")
            response_data = response.get("d")
            data = dict(response_data) if isinstance(response_data, Mapping) else {}
            return {
                "status": "reachable",
                "adapter": "obs-websocket",
                "readOnly": True,
                "endpoint": self._safe_endpoint(self.endpoint),
                "obsWebSocketVersion": data.get("obsWebSocketVersion"),
                "obsVersion": data.get("obsVersion"),
            }
        except Exception as exc:  # noqa: BLE001 - provider libraries expose varied socket errors
            return {
                "status": "unreachable",
                "code": "obs_probe_failed",
                "adapter": "obs-websocket",
                "readOnly": True,
                "endpoint": self._safe_endpoint(self.endpoint),
                "error": type(exc).__name__,
            }
        finally:
            if socket is not None:
                try:
                    socket.close()
                except OSError:
                    pass

    def _request(self, request_type: str, request_data: Mapping[str, Any] | None = None) -> dict[str, Any]:
        if not self.endpoint:
            raise RuntimeError("OBS adapter is not configured")
        if _websocket is None:
            raise RuntimeError("websocket-client dependency is missing")
        socket = None
        try:
            socket = _websocket.create_connection(self.endpoint, timeout=self.timeout)
            hello = _decode_json(socket.recv())
            if hello.get("op") != 0:
                raise RuntimeError("OBS hello was not received")
            identify: dict[str, Any] = {"op": 1, "d": {"rpcVersion": 1}}
            hello_data_raw = hello.get("d")
            hello_data = dict(hello_data_raw) if isinstance(hello_data_raw, Mapping) else {}
            auth = self._authentication(self._password, cast(Mapping[str, Any], hello_data))
            if auth:
                identify["d"]["authentication"] = auth
            socket.send(_encode_json(identify))
            if _decode_json(socket.recv()).get("op") != 2:
                raise RuntimeError("OBS identify failed")
            request_id = uuid4().hex
            socket.send(_encode_json({"op": 6, "d": {"requestType": request_type, "requestId": request_id, "requestData": dict(request_data or {})}}))
            response = _decode_json(socket.recv())
            if response.get("op") != 7:
                raise RuntimeError("OBS response frame was not received")
            response_data = response.get("d")
            data = dict(response_data) if isinstance(response_data, Mapping) else {}
            if data.get("requestId") not in {None, request_id}:
                raise RuntimeError("OBS response requestId did not match")
            request_status = data.get("requestStatus")
            status = dict(request_status) if isinstance(request_status, Mapping) else {}
            if not status.get("result", False):
                raise RuntimeError(str(status.get("comment") or "OBS request failed"))
            response_data = data.get("responseData")
            return dict(response_data) if isinstance(response_data, Mapping) else {}
        finally:
            if socket is not None:
                try:
                    socket.close()
                except OSError:
                    pass

    def get_scene_list(self) -> dict[str, Any]:
        return self._request("GetSceneList")

    def get_profile_list(self) -> dict[str, Any]:
        return self._request("GetProfileList")

    def get_current_profile(self) -> dict[str, Any]:
        return self._request("GetCurrentProfile")

    def get_current_program_scene(self) -> dict[str, Any]:
        return self._request("GetCurrentProgramScene")

    def get_stream_status(self) -> dict[str, Any]:
        return self._request("GetStreamStatus")

    def set_current_program_scene(self, scene_name: str) -> dict[str, Any]:
        return self._request("SetCurrentProgramScene", {"sceneName": scene_name})

    def set_current_profile(self, profile_name: str) -> dict[str, Any]:
        return self._request("SetCurrentProfile", {"profileName": profile_name})

    def start_stream(self) -> dict[str, Any]:
        return self._request("StartStream")

    def stop_stream(self) -> dict[str, Any]:
        return self._request("StopStream")
