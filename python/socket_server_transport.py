"""Typed Socket.IO transport boundary for the desktop server."""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from importlib import import_module
from typing import Protocol, TypeVar, cast, overload

from starlette.types import ASGIApp

JsonDict = dict[str, object]
PermissionRequestCallback = Callable[..., Awaitable[None]]
_SocketHandlerT = TypeVar("_SocketHandlerT", bound=Callable[..., Awaitable[None]])

class JsonSender(Protocol):
    async def send_json(self, msg: JsonDict) -> None: ...


class SocketIOAsyncServer(Protocol):
    def event(self, handler: _SocketHandlerT) -> _SocketHandlerT: ...

    @overload
    def on(self, event: str, handler: Callable[..., Awaitable[None]], namespace: str | None = None) -> None: ...
    @overload
    def on(self, event: str, handler: None = None, namespace: str | None = None) -> Callable[[_SocketHandlerT], _SocketHandlerT]: ...

    async def emit(
        self,
        event: str,
        data: object | None = None,
        to: str | None = None,
        room: str | None = None,
        skip_sid: str | None = None,
        namespace: str | None = None,
        callback: object | None = None,
        ignore_queue: bool = False,
    ) -> None: ...


class SocketIOAsyncServerFactory(Protocol):
    def __call__(self, **kwargs: object) -> SocketIOAsyncServer: ...


class SocketIOASGIAppFactory(Protocol):
    def __call__(self, socketio_server: SocketIOAsyncServer, socketio_path: str = "socket.io") -> ASGIApp: ...


class SocketIOModule(Protocol):
    AsyncServer: SocketIOAsyncServerFactory
    ASGIApp: SocketIOASGIAppFactory


socketio = cast(SocketIOModule, cast(object, import_module("socketio")))
