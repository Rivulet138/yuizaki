from __future__ import annotations

import importlib.util
import json
import os
import socket
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from modules.core.paths import genie_character_root, genie_data_dir_from_env

DISCOVERY_TIMEOUT_SECONDS = 0.35


def _backend_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _split_urls(value: str | None) -> list[str]:
    return [item.strip().rstrip("/") for item in (value or "").split(",") if item.strip()]


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        key = item.rstrip("/")
        if not key or key in seen:
            continue
        seen.add(key)
        result.append(key)
    return result


def _with_scheme(value: str) -> str:
    raw = value.strip().rstrip("/")
    if not raw:
        return raw
    return raw if "://" in raw else f"http://{raw}"


def _openai_base_url(value: str) -> str:
    raw = _with_scheme(value).rstrip("/")
    if raw.endswith("/v1"):
        return raw
    return f"{raw}/v1"


def _env_url_candidates(env_names: tuple[str, ...], defaults: list[str], *, openai_compatible: bool = False) -> list[str]:
    values: list[str] = []
    for env_name in env_names:
        values.extend(_split_urls(os.getenv(env_name)))
    if openai_compatible:
        values = [_openai_base_url(value) for value in values]
    else:
        values = [_with_scheme(value) for value in values]
    return _dedupe([*values, *defaults])


def _models_url(base_url: str) -> str:
    base = base_url.rstrip("/")
    return f"{base}/models" if base.endswith("/v1") else f"{base}/v1/models"


def _collections_url(base_url: str) -> str:
    return f"{base_url.rstrip('/')}/collections"


def _tcp_open(base_url: str, timeout: float = DISCOVERY_TIMEOUT_SECONDS) -> bool:
    try:
        parsed = urlparse(_with_scheme(base_url))
        host = parsed.hostname
        if not host:
            return False
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _extract_openai_models(payload: Any) -> list[str]:
    if isinstance(payload, dict):
        data = payload.get("data")
        if isinstance(data, list):
            return [
                str(item.get("id") or item.get("name") or "").strip()
                for item in data
                if isinstance(item, dict) and str(item.get("id") or item.get("name") or "").strip()
            ]
        models = payload.get("models")
        if isinstance(models, list):
            return [
                str(item.get("name") or item.get("model") or item.get("id") or item).strip()
                for item in models
                if str(item.get("name") or item.get("model") or item.get("id") or item).strip()
            ]
    if isinstance(payload, list):
        return [str(item.get("id") or item.get("name") or item).strip() for item in payload if str(item).strip()]
    return []


async def _probe_json(url: str, timeout: float) -> tuple[bool, int | None, Any, str]:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            response = await client.get(url)
        if response.status_code >= 500:
            return False, response.status_code, None, f"HTTP {response.status_code}"
        try:
            payload = response.json()
        except ValueError:
            payload = None
        return response.status_code < 500, response.status_code, payload, "ok"
    except Exception as exc:  # noqa: BLE001
        return False, None, None, str(exc)


async def _discover_llm(timeout: float) -> list[dict[str, object]]:
    specs = [
        {
            "id": "ollama",
            "label": "Ollama",
            "provider": "ollama",
            "urls": _env_url_candidates(
                ("YUIZAKI_OLLAMA_BASE_URL", "OLLAMA_BASE_URL", "OLLAMA_HOST"),
                ["http://127.0.0.1:11434/v1", "http://localhost:11434/v1"],
                openai_compatible=True,
            ),
        },
        {
            "id": "lmstudio",
            "label": "LM Studio",
            "provider": "lmstudio",
            "urls": _env_url_candidates(
                ("YUIZAKI_LM_STUDIO_BASE_URL", "LM_STUDIO_BASE_URL", "LMSTUDIO_BASE_URL"),
                ["http://127.0.0.1:1234/v1", "http://localhost:1234/v1"],
                openai_compatible=True,
            ),
        },
    ]
    results: list[dict[str, object]] = []
    for spec in specs:
        for base_url in spec["urls"]:
            ok, status_code, payload, message = await _probe_json(_models_url(str(base_url)), timeout)
            models = _extract_openai_models(payload)
            tcp_ok = ok or _tcp_open(str(base_url), timeout)
            results.append({
                "id": spec["id"],
                "label": spec["label"],
                "provider": spec["provider"],
                "base_url": base_url,
                "ok": tcp_ok,
                "status_code": status_code,
                "models": models,
                "message": "models detected" if models else ("service reachable" if tcp_ok else message),
            })
    return results


async def _discover_asr(timeout: float) -> list[dict[str, object]]:
    urls = _env_url_candidates(
        ("YUIZAKI_ASR_BASE_URL", "ASR_BASE_URL", "YUIZAKI_SENSEVOICE_BASE_URL"),
        ["http://127.0.0.1:8899/v1", "http://localhost:8899/v1"],
        openai_compatible=True,
    )
    results: list[dict[str, object]] = []
    for base_url in urls:
        ok, status_code, _payload, message = await _probe_json(_models_url(base_url), timeout)
        tcp_ok = ok or _tcp_open(base_url, timeout)
        results.append({
            "id": "sensevoice-service",
            "label": "SenseVoice / FunASR",
            "provider": "sensevoice-service",
            "base_url": base_url,
            "ok": tcp_ok,
            "status_code": status_code,
            "message": "service reachable" if tcp_ok else message,
        })
    return results


_GENIE_BASE_MODEL_FILES = (
    "t2s_encoder_fp32.bin",
    "t2s_encoder_fp32.onnx",
    "t2s_first_stage_decoder_fp32.onnx",
    "t2s_shared_fp16.bin",
    "t2s_stage_decoder_fp32.onnx",
    "vits_fp16.bin",
    "vits_fp32.onnx",
)
_GENIE_V2PP_MODEL_FILES = (
    *_GENIE_BASE_MODEL_FILES,
    "prompt_encoder_fp16.bin",
    "prompt_encoder_fp32.onnx",
)
_GENIE_CHARACTER_LANGUAGES = {
    "mika": "ja",
    "feibi": "zh",
    "thirtyseven": "en",
}


def discover_genie_tts_characters(
    *,
    character_root: Path | None = None,
    genie_data_dir: Path | None = None,
) -> list[dict[str, object]]:
    """Enumerate local Genie character bundles and their reference prompts."""
    root = character_root or genie_character_root()
    data_dir = genie_data_dir or genie_data_dir_from_env()
    shared_missing: list[str] = []
    if not (data_dir / "speaker_encoder.onnx").is_file():
        shared_missing.append("speaker_encoder.onnx")
    if not (data_dir / "chinese-hubert-base").is_dir():
        shared_missing.append("chinese-hubert-base")
    if not (data_dir / "G2P").is_dir():
        shared_missing.append("G2P")

    if not root.is_dir():
        return []

    characters: list[dict[str, object]] = []
    for character_dir in sorted((item for item in root.iterdir() if item.is_dir()), key=lambda item: item.name.casefold()):
        model_dir = character_dir / "tts_models"
        if not model_dir.is_dir():
            model_dir = character_dir
        missing = [name for name in _GENIE_V2PP_MODEL_FILES if not (model_dir / name).is_file()]

        prompt_audio: Path | None = None
        prompt_text = ""
        metadata_path = character_dir / "prompt_wav.json"
        if metadata_path.is_file():
            try:
                metadata = json.loads(metadata_path.read_text(encoding="utf-8-sig"))
                normal = metadata.get("Normal") if isinstance(metadata, dict) else None
                if not isinstance(normal, dict) and isinstance(metadata, dict):
                    normal = next((item for item in metadata.values() if isinstance(item, dict)), None)
                if isinstance(normal, dict):
                    prompt_text = str(normal.get("text") or "").strip()
                    wav_name = str(normal.get("wav") or "").strip()
                    if wav_name and Path(wav_name).name == wav_name:
                        candidate = character_dir / "prompt_wav" / wav_name
                        if candidate.is_file():
                            prompt_audio = candidate
            except (OSError, ValueError, TypeError):
                missing.append("prompt_wav.json")
        if prompt_audio is None:
            prompt_candidates = sorted((character_dir / "prompt_wav").glob("*.wav")) if (character_dir / "prompt_wav").is_dir() else []
            prompt_audio = prompt_candidates[0] if prompt_candidates else None
        if prompt_audio is None:
            missing.append("prompt_wav/*.wav")
        if not prompt_text:
            missing.append("prompt text")

        def relative(path: Path) -> str:
            resolved = path.resolve()
            try:
                return resolved.relative_to(_backend_root().resolve()).as_posix()
            except ValueError:
                return str(resolved)
        details = list(dict.fromkeys(shared_missing + missing))
        characters.append({
            "id": character_dir.name,
            "label": character_dir.name,
            "language": _GENIE_CHARACTER_LANGUAGES.get(character_dir.name.casefold(), "auto"),
            "model_dir": relative(model_dir),
            "ref_audio": relative(prompt_audio) if prompt_audio else "",
            "ref_text": prompt_text,
            "ready": not details,
            "details": details,
        })
    return characters


def _discover_tts() -> list[dict[str, object]]:
    installed = importlib.util.find_spec("genie_tts") is not None
    candidates = (Path(value).expanduser() for value in _split_urls(os.getenv("YUIZAKI_GENIE_MODEL_DIRS")))
    model_dir = next((
        candidate for candidate in candidates
        if all((candidate / name).is_file() for name in _GENIE_BASE_MODEL_FILES)
    ), None)
    return [{
        "id": "genie-tts",
        "label": "Genie TTS",
        "provider": "genie-tts",
        "ok": installed,
        "installed": installed,
        "model_dir": str(model_dir) if model_dir else "",
        "model_dir_exists": model_dir is not None,
        "message": "library installed" if installed else "not found",
    }]


async def _discover_svc(timeout: float) -> list[dict[str, object]]:
    urls = _env_url_candidates(
        ("YUIZAKI_SVC_BASE_URL", "SVC_BASE_URL", "SOULX_BASE_URL"),
        ["http://127.0.0.1:7861", "http://localhost:7861"],
    )
    return [
        {
            "id": "soulx-service",
            "label": "SoulX-Singer-SVC",
            "provider": "soulx-service",
            "base_url": base_url,
            "ok": _tcp_open(base_url, timeout),
            "message": "service reachable" if _tcp_open(base_url, timeout) else "not listening",
        }
        for base_url in urls
    ]


async def _discover_memory(timeout: float) -> list[dict[str, object]]:
    urls = _env_url_candidates(
        ("YUIZAKI_QDRANT_URL", "QDRANT_URL"),
        ["http://127.0.0.1:6333", "http://localhost:6333"],
    )
    results: list[dict[str, object]] = []
    for base_url in urls:
        ok, status_code, _payload, message = await _probe_json(_collections_url(base_url), timeout)
        tcp_ok = ok or _tcp_open(base_url, timeout)
        results.append({
            "id": "qdrant",
            "label": "Qdrant",
            "backend": "qdrant",
            "qdrant_url": base_url,
            "ok": tcp_ok,
            "status_code": status_code,
            "message": "service reachable" if tcp_ok else message,
        })
    return results


async def discover_local_runtime_candidates(timeout: float = DISCOVERY_TIMEOUT_SECONDS) -> dict[str, object]:
    return {
        "llm": await _discover_llm(timeout),
        "asr": await _discover_asr(timeout),
        "tts": _discover_tts(),
        "svc": await _discover_svc(timeout),
        "memory": await _discover_memory(timeout),
    }
