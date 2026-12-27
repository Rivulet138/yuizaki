"""Credential projection and connection-change rules for settings."""

from __future__ import annotations

from copy import deepcopy

from ..llm.providers import normalize_llm_base_url, normalize_llm_provider
from .settings_store import SETTINGS_SECRET_MASK

SECRET_FIELD_NAMES = {"api_key", "vision_api_key", "qdrant_api_key"}


def mask_sensitive_settings(value: object) -> object:
    if isinstance(value, list):
        return [mask_sensitive_settings(item) for item in value]
    if not isinstance(value, dict):
        return deepcopy(value)
    return {
        key: SETTINGS_SECRET_MASK if key in SECRET_FIELD_NAMES and bool(child) else mask_sensitive_settings(child)
        for key, child in value.items()
    }


def drop_secret_placeholders(value: object) -> object:
    if isinstance(value, list):
        return [drop_secret_placeholders(item) for item in value]
    if not isinstance(value, dict):
        return deepcopy(value)
    result: dict[str, object] = {}
    for key, child in value.items():
        # Secret values are owned by the Electron credential vault. A masked or
        # empty value in a regular settings patch means "leave it unchanged";
        # clearing is an explicit DELETE /api/settings/{key} operation.
        if key in SECRET_FIELD_NAMES and (child == SETTINGS_SECRET_MASK or child == ""):
            continue
        cleaned = drop_secret_placeholders(child)
        if isinstance(child, dict) and isinstance(cleaned, dict) and not cleaned:
            continue
        result[key] = cleaned
    return result


def preserve_current_secrets(target: object, current: object) -> object:
    if not isinstance(target, dict) or not isinstance(current, dict):
        return deepcopy(target)
    result = deepcopy(target)
    for key, current_child in current.items():
        if key in SECRET_FIELD_NAMES:
            result[key] = deepcopy(current_child)
            continue
        target_child = result.get(key)
        if isinstance(target_child, dict) and isinstance(current_child, dict):
            result[key] = preserve_current_secrets(target_child, current_child)
    return result


def clear_changed_connection_secrets(
    current: dict[str, object],
    candidate: dict[str, object],
    patch: dict[str, object],
) -> None:
    """Drop credentials when a provider connection changes without a new key."""
    llm_current = current.get("llm")
    llm_candidate = candidate.get("llm")
    llm_patch = patch.get("llm", {})
    if not isinstance(llm_current, dict) or not isinstance(llm_candidate, dict) or not isinstance(llm_patch, dict):
        return

    if llm_candidate.get("profile_id", "") != llm_current.get("profile_id", "") and "api_key" not in llm_patch:
        profiles = llm_candidate.get("profiles", {})
        profile = profiles.get(llm_candidate.get("profile_id"), {}) if isinstance(profiles, dict) else {}
        llm_candidate["api_key"] = str(profile.get("api_key") or "") if isinstance(profile, dict) else ""
        llm_patch["api_key"] = llm_candidate["api_key"]

    def changed(provider_key: str, base_key: str, credential_key: str) -> bool:
        old_provider = normalize_llm_provider(llm_current.get(provider_key, "custom"), str(llm_current.get(base_key, "")))
        new_provider = normalize_llm_provider(llm_candidate.get(provider_key, old_provider), str(llm_candidate.get(base_key, "")))
        old_base = normalize_llm_base_url(str(llm_current.get(base_key, "")), old_provider)
        new_base = normalize_llm_base_url(str(llm_candidate.get(base_key, "")), new_provider)
        return (old_provider, old_base) != (new_provider, new_base) and credential_key not in llm_patch

    for provider_key, base_key, credential_key in (
        ("provider", "base_url", "api_key"),
        ("vision_provider", "vision_base_url", "vision_api_key"),
    ):
        if changed(provider_key, base_key, credential_key):
            llm_candidate[credential_key] = ""
