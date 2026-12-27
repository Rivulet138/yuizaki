"""Machine-readable HTTP route contract for the Electron control proxy."""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, cast

import fastapi.routing as fastapi_routing
from fastapi import FastAPI
from fastapi.routing import APIRoute

DEFAULT_PROXY_PREFIXES = ("/api/", "/memory/", "/system/", "/health", "/v1/")


def build_route_manifest(
    app: FastAPI,
    *,
    proxy_prefixes: Iterable[str] = DEFAULT_PROXY_PREFIXES,
) -> dict[str, Any]:
    prefixes = tuple(proxy_prefixes)
    routes: list[dict[str, Any]] = []
    iter_contexts = getattr(fastapi_routing, "iter_route_contexts", None)
    # Older FastAPI versions already flatten include_router() into APIRoutes.
    effective_routes = cast(
        Iterable[Any], iter_contexts(app.routes) if callable(iter_contexts) else app.routes,
    )
    for route in effective_routes:
        if not isinstance(getattr(route, "original_route", route), APIRoute):
            continue
        path = str(route.path)
        if not any(
            path == prefix.rstrip("/")
            or path.startswith(prefix if prefix.endswith("/") else prefix + "/")
            for prefix in prefixes
        ):
            continue
        methods = sorted(str(method).upper() for method in (route.methods or set()))
        routes.append({
            "path": path,
            "methods": methods,
            "name": route.name,
            "proxy": True,
        })
    routes.sort(key=lambda item: (str(item["path"]), tuple(item["methods"])))
    return {
        "schema_version": 1,
        "proxy_prefixes": list(prefixes),
        "routes": routes,
    }


__all__ = ["DEFAULT_PROXY_PREFIXES", "build_route_manifest"]
