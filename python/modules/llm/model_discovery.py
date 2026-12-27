"""Model catalog requests and provider response normalization."""

from collections.abc import Callable
from typing import Any

import httpx


def extract_model_ids(payload: Any) -> list[str]:
    if isinstance(payload, dict):
        raw_models = payload.get("data")
        if not isinstance(raw_models, list):
            raw_models = payload.get("models")
    else:
        raw_models = payload
    if not isinstance(raw_models, list):
        return []

    ids: list[str] = []
    seen: set[str] = set()
    for item in raw_models:
        model_id = ""
        if isinstance(item, dict):
            model_id = str(item.get("id") or item.get("name") or "").strip()
        elif isinstance(item, str):
            model_id = item.strip()
        if model_id and model_id not in seen:
            seen.add(model_id)
            ids.append(model_id)
    return ids


async def request_model_ids(
    http: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    *,
    parse_ids: Callable[[Any], list[str]] = extract_model_ids,
) -> list[str]:
    response = await http.get(url, headers=headers)
    response.raise_for_status()
    return parse_ids(response.json())
