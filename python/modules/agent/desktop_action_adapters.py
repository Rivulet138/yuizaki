"""Native desktop adapters and their shared boundary types.

This module owns platform discovery and actions. It has no dependency on the
controller, lease authority, or tool registration in desktop_actions.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import hashlib
import os
import secrets
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, ClassVar, Literal, Protocol

MAX_WINDOWS = 100
MAX_LABEL_LENGTH = 160


class DesktopActionError(RuntimeError):
    """A deterministic native desktop rejection."""

    def __init__(self, code: str, message: str, *, category: str | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.category = category


def _bounded_label(value: object) -> str:
    text = " ".join(str(value or "").replace("\x00", " ").split())
    return text[:MAX_LABEL_LENGTH]


@dataclass(frozen=True)
class NativeWindowTarget:
    """Adapter-only target. ``native_id`` must never be serialized."""

    native_id: int
    title: str
    app_label: str
    fingerprint: str
    visible: bool = True
    app_fingerprint: str = ""
    window_fingerprint: str = ""


@dataclass(frozen=True)
class WindowDescriptor:
    """Compatibility-safe public descriptor with only a random lease."""

    window_id: str
    title: str
    process_id: int | None = None
    visible: bool = True
    app_label: str = ""

    def to_dict(self) -> dict[str, Any]:
        # process_id is deliberately omitted even when a legacy caller supplied it.
        return {
            "target_lease": self.window_id,
            "title": _bounded_label(self.title),
            "app_label": _bounded_label(self.app_label),
            "visible": bool(self.visible),
        }


@dataclass(frozen=True)
class NativeDesktopResult:
    category: Literal["completed", "requested"]
    evidence: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class DesktopActionStopFence:
    issued_stop_epoch: int
    issued_feature_revision: int
    issued_revocation_generation: int
    _state_provider: Callable[[], tuple[int, int, int, bool, bool]]
    _authorization_provider: Callable[[], bool] | None = None

    @property
    def stopped(self) -> bool:
        stop_epoch, feature_revision, revocation_generation, enabled, emergency_stopped = self._state_provider()
        return (
            not enabled
            or emergency_stopped
            or stop_epoch != self.issued_stop_epoch
            or feature_revision != self.issued_feature_revision
            or revocation_generation != self.issued_revocation_generation
            or (
                self._authorization_provider is not None
                and not self._authorization_provider()
            )
        )

    def raise_if_stopped(self) -> None:
        if self.stopped:
            _stop, _revision, _revocation, enabled, emergency_stopped = self._state_provider()
            code = "DA_EMERGENCY_STOPPED" if emergency_stopped or not enabled else "DA_ACTION_REVOKED"
            raise DesktopActionError(code, "desktop action was fenced")


class DesktopActionAdapter(Protocol):
    def discover(self, *, limit: int = MAX_WINDOWS) -> list[NativeWindowTarget]: ...

    def focus(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult: ...

    def request_close(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult: ...


def _fingerprint(*parts: object) -> str:
    material = "\x1f".join(str(part) for part in parts)
    return hashlib.sha256(material.encode("utf-8", errors="replace")).hexdigest()


class WindowsDesktopActionAdapter:
    """Bounded user32 window discovery, focus, and graceful WM_CLOSE."""

    WM_CLOSE = 0x0010
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    def __init__(self, *, close_observation_seconds: float = 0.25) -> None:
        if os.name != "nt":
            raise DesktopActionError("DA_PLATFORM_UNAVAILABLE", "Windows user32 is unavailable")
        self._user32 = ctypes.WinDLL("user32", use_last_error=True)
        hwnd = ctypes.c_void_p
        self._user32.IsWindow.argtypes = [hwnd]
        self._user32.IsWindow.restype = ctypes.c_int
        self._user32.IsWindowVisible.argtypes = [hwnd]
        self._user32.IsWindowVisible.restype = ctypes.c_int
        self._user32.GetWindowTextLengthW.argtypes = [hwnd]
        self._user32.GetWindowTextLengthW.restype = ctypes.c_int
        self._user32.GetWindowTextW.argtypes = [hwnd, ctypes.c_wchar_p, ctypes.c_int]
        self._user32.GetWindowTextW.restype = ctypes.c_int
        self._user32.GetClassNameW.argtypes = [hwnd, ctypes.c_wchar_p, ctypes.c_int]
        self._user32.GetClassNameW.restype = ctypes.c_int
        self._user32.GetWindowThreadProcessId.argtypes = [hwnd, ctypes.POINTER(ctypes.c_ulong)]
        self._user32.GetWindowThreadProcessId.restype = ctypes.c_ulong
        self._user32.SetForegroundWindow.argtypes = [hwnd]
        self._user32.SetForegroundWindow.restype = ctypes.c_int
        self._user32.GetForegroundWindow.argtypes = []
        self._user32.GetForegroundWindow.restype = hwnd
        self._user32.PostMessageW.argtypes = [hwnd, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
        self._user32.PostMessageW.restype = ctypes.c_int
        self._kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._kernel32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        self._kernel32.OpenProcess.restype = ctypes.c_void_p
        self._kernel32.QueryFullProcessImageNameW.argtypes = [
            ctypes.c_void_p, ctypes.c_ulong, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_ulong),
        ]
        self._kernel32.QueryFullProcessImageNameW.restype = ctypes.c_int
        self._kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        self._kernel32.CloseHandle.restype = ctypes.c_int
        self._close_observation_seconds = max(0.0, min(float(close_observation_seconds), 1.0))

    def _process_image_identity(self, process_id: int, app_label: str, hwnd: int) -> str:
        process = self._kernel32.OpenProcess(self.PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id)
        if process:
            try:
                size = ctypes.c_ulong(32768)
                buffer = ctypes.create_unicode_buffer(size.value)
                if self._kernel32.QueryFullProcessImageNameW(process, 0, buffer, ctypes.byref(size)):
                    return _fingerprint("win32-image", buffer.value.casefold())
            finally:
                self._kernel32.CloseHandle(process)
        # Process IDs are reusable and may be unavailable. A denied query must
        # narrow authorization to one window instead of grouping unknown apps.
        return _fingerprint("win32-window-process", hwnd, process_id, app_label)

    def _target(self, hwnd: int) -> NativeWindowTarget | None:
        if not self._user32.IsWindow(hwnd) or not self._user32.IsWindowVisible(hwnd):
            return None
        length = min(max(int(self._user32.GetWindowTextLengthW(hwnd)), 0), 4096)
        if length <= 0:
            return None
        title_buffer = ctypes.create_unicode_buffer(length + 1)
        self._user32.GetWindowTextW(hwnd, title_buffer, length + 1)
        title = _bounded_label(title_buffer.value)
        if not title:
            return None
        class_buffer = ctypes.create_unicode_buffer(257)
        self._user32.GetClassNameW(hwnd, class_buffer, 256)
        app_label = _bounded_label(class_buffer.value) or "Windows application"
        process_id = ctypes.c_ulong(0)
        self._user32.GetWindowThreadProcessId(hwnd, ctypes.byref(process_id))
        return NativeWindowTarget(
            native_id=int(hwnd),
            title=title,
            app_label=app_label,
            fingerprint=_fingerprint("win32", int(hwnd), int(process_id.value), app_label, title),
            app_fingerprint=self._process_image_identity(int(process_id.value), app_label, int(hwnd)),
            window_fingerprint=_fingerprint("win32-window", int(hwnd), int(process_id.value)),
        )

    def discover(self, *, limit: int = MAX_WINDOWS) -> list[NativeWindowTarget]:
        bounded_limit = max(1, min(int(limit), MAX_WINDOWS))
        result: list[NativeWindowTarget] = []
        callback_type = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

        @callback_type
        def callback(hwnd: int, _lparam: int) -> bool:
            target = self._target(int(hwnd))
            if target is not None:
                result.append(target)
            return len(result) < bounded_limit

        # EnumWindows returns zero when our callback intentionally stops early.
        self._user32.EnumWindows(callback, 0)
        return result[:bounded_limit]

    def _revalidate(self, target: NativeWindowTarget) -> NativeWindowTarget:
        current = self._target(target.native_id)
        if current is None:
            raise DesktopActionError("DA_TARGET_GONE", "target window no longer exists")
        if not secrets.compare_digest(current.fingerprint, target.fingerprint):
            raise DesktopActionError("DA_TARGET_RECYCLED", "target window identity changed")
        return current

    def focus(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        current = self._revalidate(target)
        fence.raise_if_stopped()
        if not self._user32.SetForegroundWindow(current.native_id):
            raise DesktopActionError("DA_FOCUS_REJECTED", "Windows rejected foreground focus")
        fence.raise_if_stopped()
        if int(self._user32.GetForegroundWindow()) != current.native_id:
            raise DesktopActionError("DA_POSTCONDITION_FAILED", "foreground focus was not established")
        return NativeDesktopResult("completed", {"foreground_verified": "true"})

    def request_close(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        current = self._revalidate(target)
        fence.raise_if_stopped()
        if not self._user32.PostMessageW(current.native_id, self.WM_CLOSE, 0, 0):
            raise DesktopActionError("DA_CLOSE_REJECTED", "Windows rejected WM_CLOSE")
        deadline = time.monotonic() + self._close_observation_seconds
        while time.monotonic() < deadline and self._user32.IsWindow(current.native_id):
            fence.raise_if_stopped()
            time.sleep(0.01)
        fence.raise_if_stopped()
        state = "closed" if not self._user32.IsWindow(current.native_id) else "still_open"
        return NativeDesktopResult("requested", {"message": "WM_CLOSE", "observed_state": state})


class _XWindowAttributes(ctypes.Structure):
    _fields_: ClassVar[list[tuple[str, Any]]] = [  # pyright: ignore[reportIncompatibleVariableOverride]
        ("x", ctypes.c_int), ("y", ctypes.c_int), ("width", ctypes.c_int),
        ("height", ctypes.c_int), ("border_width", ctypes.c_int),
        ("depth", ctypes.c_int), ("visual", ctypes.c_void_p),
        ("root", ctypes.c_ulong), ("class_", ctypes.c_int),
        ("bit_gravity", ctypes.c_int), ("win_gravity", ctypes.c_int),
        ("backing_store", ctypes.c_int), ("backing_planes", ctypes.c_ulong),
        ("backing_pixel", ctypes.c_ulong), ("save_under", ctypes.c_int),
        ("colormap", ctypes.c_ulong), ("map_installed", ctypes.c_int),
        ("map_state", ctypes.c_int), ("all_event_masks", ctypes.c_long),
        ("your_event_mask", ctypes.c_long), ("do_not_propagate_mask", ctypes.c_long),
        ("override_redirect", ctypes.c_int), ("screen", ctypes.c_void_p),
    ]


class _XClientMessageData(ctypes.Union):
    _fields_: ClassVar[list[tuple[str, Any]]] = [  # pyright: ignore[reportIncompatibleVariableOverride]
        ("b", ctypes.c_char * 20), ("s", ctypes.c_short * 10), ("l", ctypes.c_long * 5),
    ]


class _XClientMessageEvent(ctypes.Structure):
    _fields_: ClassVar[list[tuple[str, Any]]] = [  # pyright: ignore[reportIncompatibleVariableOverride]
        ("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int),
        ("display", ctypes.c_void_p), ("window", ctypes.c_ulong),
        ("message_type", ctypes.c_ulong), ("format", ctypes.c_int),
        ("data", _XClientMessageData),
    ]


class _XEvent(ctypes.Union):
    _fields_: ClassVar[list[tuple[str, Any]]] = [  # pyright: ignore[reportIncompatibleVariableOverride]
        ("type", ctypes.c_int), ("xclient", _XClientMessageEvent), ("pad", ctypes.c_long * 24),
    ]


class _XClassHint(ctypes.Structure):
    _fields_: ClassVar[list[tuple[str, Any]]] = [  # pyright: ignore[reportIncompatibleVariableOverride]
        ("res_name", ctypes.c_void_p),
        ("res_class", ctypes.c_void_p),
    ]


class X11DesktopActionAdapter:
    """ctypes-only X11 implementation; pure Wayland is explicitly rejected."""

    IS_VIEWABLE = 2
    REVERT_TO_PARENT = 2
    CURRENT_TIME = 0
    CLIENT_MESSAGE = 33

    def __init__(self, *, close_observation_seconds: float = 0.25) -> None:
        session_type = os.environ.get("XDG_SESSION_TYPE", "").strip().lower()
        if session_type == "wayland":
            raise DesktopActionError("DA_WAYLAND_UNSUPPORTED", "pure Wayland window control is unsupported")
        if session_type != "x11" or not os.environ.get("DISPLAY"):
            raise DesktopActionError("DA_X11_UNAVAILABLE", "an explicit X11 session and DISPLAY are required")
        library = ctypes.util.find_library("X11")
        if not library:
            raise DesktopActionError("DA_X11_UNAVAILABLE", "libX11 was not found")
        self._x11 = ctypes.CDLL(library)
        display_pointer = ctypes.c_void_p
        window = ctypes.c_ulong
        atom = ctypes.c_ulong
        self._x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
        self._x11.XOpenDisplay.restype = ctypes.c_void_p
        self._display = self._x11.XOpenDisplay(None)
        if not self._display:
            raise DesktopActionError("DA_X11_UNAVAILABLE", "XOpenDisplay failed")
        self._x11.XDefaultRootWindow.argtypes = [display_pointer]
        self._x11.XDefaultRootWindow.restype = ctypes.c_ulong
        self._root = int(self._x11.XDefaultRootWindow(self._display))
        self._x11.XFetchName.argtypes = [display_pointer, window, ctypes.POINTER(ctypes.c_char_p)]
        self._x11.XFetchName.restype = ctypes.c_int
        self._x11.XGetClassHint.argtypes = [display_pointer, window, ctypes.POINTER(_XClassHint)]
        self._x11.XGetClassHint.restype = ctypes.c_int
        self._x11.XFree.argtypes = [ctypes.c_void_p]
        self._x11.XFree.restype = ctypes.c_int
        self._x11.XGetWindowAttributes.argtypes = [display_pointer, window, ctypes.POINTER(_XWindowAttributes)]
        self._x11.XGetWindowAttributes.restype = ctypes.c_int
        self._x11.XQueryTree.argtypes = [
            display_pointer, window, ctypes.POINTER(window), ctypes.POINTER(window),
            ctypes.POINTER(ctypes.POINTER(window)), ctypes.POINTER(ctypes.c_uint),
        ]
        self._x11.XQueryTree.restype = ctypes.c_int
        self._x11.XSetInputFocus.argtypes = [display_pointer, window, ctypes.c_int, ctypes.c_ulong]
        self._x11.XSetInputFocus.restype = ctypes.c_int
        self._x11.XGetInputFocus.argtypes = [display_pointer, ctypes.POINTER(window), ctypes.POINTER(ctypes.c_int)]
        self._x11.XGetInputFocus.restype = ctypes.c_int
        self._x11.XInternAtom.argtypes = [display_pointer, ctypes.c_char_p, ctypes.c_int]
        self._x11.XInternAtom.restype = atom
        self._x11.XSendEvent.argtypes = [display_pointer, window, ctypes.c_int, ctypes.c_long, ctypes.POINTER(_XEvent)]
        self._x11.XSendEvent.restype = ctypes.c_int
        self._x11.XFlush.argtypes = [display_pointer]
        self._x11.XFlush.restype = ctypes.c_int
        self._close_observation_seconds = max(0.0, min(float(close_observation_seconds), 1.0))
        self._lock = threading.Lock()

    def _title(self, window: int) -> str:
        name = ctypes.c_char_p()
        if not self._x11.XFetchName(self._display, ctypes.c_ulong(window), ctypes.byref(name)) or not name.value:
            return ""
        try:
            return _bounded_label(name.value.decode("utf-8", errors="replace"))
        finally:
            self._x11.XFree(name)

    def _target(self, window: int) -> NativeWindowTarget | None:
        attributes = _XWindowAttributes()
        if not self._x11.XGetWindowAttributes(self._display, ctypes.c_ulong(window), ctypes.byref(attributes)):
            return None
        if attributes.map_state != self.IS_VIEWABLE or attributes.override_redirect:
            return None
        title = self._title(window)
        if not title:
            return None
        class_hint = _XClassHint()
        app_label = "X11 application"
        app_identity = _fingerprint("x11-window", window)
        if self._x11.XGetClassHint(self._display, ctypes.c_ulong(window), ctypes.byref(class_hint)):
            try:
                name_bytes = ctypes.cast(class_hint.res_name, ctypes.c_char_p).value if class_hint.res_name else None
                class_bytes = ctypes.cast(class_hint.res_class, ctypes.c_char_p).value if class_hint.res_class else None
                name = name_bytes.decode("utf-8", errors="replace") if name_bytes else ""
                class_name = class_bytes.decode("utf-8", errors="replace") if class_bytes else ""
                if class_name or name:
                    app_label = _bounded_label(class_name or name)
                    app_identity = _fingerprint("x11-wm-class", class_name.casefold(), name.casefold())
            finally:
                if class_hint.res_name:
                    self._x11.XFree(class_hint.res_name)
                if class_hint.res_class:
                    self._x11.XFree(class_hint.res_class)
        return NativeWindowTarget(
            native_id=window,
            title=title,
            app_label=app_label,
            fingerprint=_fingerprint("x11", window, title, attributes.width, attributes.height),
            app_fingerprint=app_identity,
            window_fingerprint=_fingerprint("x11-window", window),
        )

    def discover(self, *, limit: int = MAX_WINDOWS) -> list[NativeWindowTarget]:
        bounded_limit = max(1, min(int(limit), MAX_WINDOWS))
        root_return = ctypes.c_ulong()
        parent_return = ctypes.c_ulong()
        children = ctypes.POINTER(ctypes.c_ulong)()
        count = ctypes.c_uint()
        with self._lock:
            if not self._x11.XQueryTree(
                self._display, ctypes.c_ulong(self._root), ctypes.byref(root_return),
                ctypes.byref(parent_return), ctypes.byref(children), ctypes.byref(count),
            ):
                raise DesktopActionError("DA_DISCOVERY_FAILED", "XQueryTree failed")
            try:
                targets: list[NativeWindowTarget] = []
                for index in range(min(int(count.value), MAX_WINDOWS * 4)):
                    target = self._target(int(children[index]))
                    if target is not None:
                        targets.append(target)
                    if len(targets) >= bounded_limit:
                        break
                return targets
            finally:
                if children:
                    self._x11.XFree(children)

    def _revalidate(self, target: NativeWindowTarget) -> NativeWindowTarget:
        current = self._target(target.native_id)
        if current is None:
            raise DesktopActionError("DA_TARGET_GONE", "target window no longer exists")
        if not secrets.compare_digest(current.fingerprint, target.fingerprint):
            raise DesktopActionError("DA_TARGET_RECYCLED", "target window identity changed")
        return current

    def focus(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        with self._lock:
            current = self._revalidate(target)
            fence.raise_if_stopped()
            self._x11.XSetInputFocus(
                self._display, ctypes.c_ulong(current.native_id), self.REVERT_TO_PARENT, self.CURRENT_TIME,
            )
            self._x11.XFlush(self._display)
            focused = ctypes.c_ulong()
            revert = ctypes.c_int()
            self._x11.XGetInputFocus(self._display, ctypes.byref(focused), ctypes.byref(revert))
            fence.raise_if_stopped()
            if int(focused.value) != current.native_id:
                raise DesktopActionError("DA_POSTCONDITION_FAILED", "X11 input focus was not established")
            return NativeDesktopResult("completed", {"input_focus_verified": "true"})

    def request_close(self, target: NativeWindowTarget, fence: DesktopActionStopFence) -> NativeDesktopResult:
        with self._lock:
            current = self._revalidate(target)
            wm_protocols = int(self._x11.XInternAtom(self._display, b"WM_PROTOCOLS", 0))
            wm_delete = int(self._x11.XInternAtom(self._display, b"WM_DELETE_WINDOW", 0))
            if not wm_protocols or not wm_delete:
                raise DesktopActionError("DA_CLOSE_UNSUPPORTED", "WM_DELETE_WINDOW is unavailable")
            event = _XEvent()
            event.xclient.type = self.CLIENT_MESSAGE
            event.xclient.display = self._display
            event.xclient.window = current.native_id
            event.xclient.message_type = wm_protocols
            event.xclient.format = 32
            event.xclient.data.l[0] = wm_delete
            event.xclient.data.l[1] = self.CURRENT_TIME
            fence.raise_if_stopped()
            if not self._x11.XSendEvent(self._display, ctypes.c_ulong(current.native_id), 0, 0, ctypes.byref(event)):
                raise DesktopActionError("DA_CLOSE_REJECTED", "X11 rejected WM_DELETE_WINDOW")
            self._x11.XFlush(self._display)
        deadline = time.monotonic() + self._close_observation_seconds
        state = "still_open"
        while time.monotonic() < deadline:
            fence.raise_if_stopped()
            with self._lock:
                if self._target(current.native_id) is None:
                    state = "closed"
                    break
            time.sleep(0.01)
        return NativeDesktopResult("requested", {"message": "WM_DELETE_WINDOW", "observed_state": state})
