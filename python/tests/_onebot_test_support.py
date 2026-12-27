from __future__ import annotations

import asyncio
from types import SimpleNamespace

import httpx
from fastapi import FastAPI
from modules.system.message_connectors import MessageConnectorRegistry
from routes.connector_api import create_message_connector_router

HEADERS = {"Authorization": "Bearer bridge-secret"}
WEBHOOK = "/api/system/connectors/qq/webhook"


def _registry(**config: object) -> MessageConnectorRegistry:
    registry = MessageConnectorRegistry(
        env={}, http_post=lambda *_args: {"status": "ok", "retcode": 0, "ok": True, "sent": True},
    )
    registry.update_config("qq", {
        "bridgeUrl": "http://127.0.0.1:3000", "bridgeToken": "bridge-secret",
        "bridgeProtocol": "onebot11", "enabled": True, **config,
    })
    return registry


def _event(event_id: int = 1, *, user_id: int = 42, group_id: int | None = None) -> dict:
    event = {
        "post_type": "message", "message_id": event_id, "self_id": 99,
        "user_id": user_id, "sender": {"user_id": user_id},
        "message": [{"type": "text", "data": {"text": "你好"}}],
    }
    if group_id is not None:
        event["group_id"] = group_id
        event["message"].insert(0, {"type": "at", "data": {"qq": "99"}})
    return event


class TurnService:
    def __init__(self) -> None:
        self.requests: list = []
        self.release: asyncio.Event | None = None
        self.error = False
        self.outcome = "completed"
        self.seen: set[str] = set()

    async def execute(self, _trigger: str, request: object) -> SimpleNamespace:
        self.requests.append(request)
        if self.release is not None:
            await self.release.wait()
        if self.error:
            raise RuntimeError("test turn failed")
        request_id = request.request_id
        replayed = request_id in self.seen
        self.seen.add(request_id)
        return SimpleNamespace(
            replayed=replayed, context=SimpleNamespace(turn_id=request.turn_id),
            result=SimpleNamespace(outcome=self.outcome, reply="收到"),
        )


def _client(registry, service, store=None, *, fast_ack=False) -> httpx.AsyncClient:
    app = FastAPI()
    app.include_router(create_message_connector_router(
        registry_provider=lambda: registry, turn_service_provider=lambda: service,
        active_workspace_id_provider=lambda: "default",
        delivery_store_provider=(lambda: store) if store is not None else None,
        fast_ack_connectors={"qq"} if fast_ack else None,
    ))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", headers=HEADERS)
