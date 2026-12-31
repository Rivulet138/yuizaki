"""Small router registry used by the composition root during migration."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, FastAPI


class RouterRegistry:
    def __init__(self, app: FastAPI):
        self.app = app
        self.registered: list[str] = []

    def include(self, router: APIRouter, *, name: str | None = None, **kwargs: Any) -> None:
        self.app.include_router(router, **kwargs)
        self.registered.append(name or getattr(router, "prefix", "router") or "router")

__all__ = ["RouterRegistry"]
