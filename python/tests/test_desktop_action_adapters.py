"""Native desktop adapter boundaries without invoking host window APIs."""

from types import SimpleNamespace

import pytest
from modules.agent import desktop_action_adapters as native
from modules.agent import desktop_actions
from modules.agent.desktop_actions import DesktopActionError, SystemDesktopActionAdapter


def _fence(*, stopped=False):
    return desktop_actions.DesktopActionStopFence(
        0, 0, 0, lambda: (0, 0, 0, True, stopped)
    )


def test_system_adapter_resolves_original_module_factory_once(monkeypatch):
    calls = []
    target = desktop_actions.NativeWindowTarget(7, "Window", "App", "identity")
    fence = _fence()
    completed = desktop_actions.NativeDesktopResult("completed")
    requested = desktop_actions.NativeDesktopResult("requested")
    driver = SimpleNamespace(
        discover=lambda **kwargs: calls.append(("discover", kwargs)) or [target],
        focus=lambda *args: calls.append(("focus", args)) or completed,
        request_close=lambda *args: calls.append(("close", args)) or requested,
    )
    monkeypatch.setattr(
        desktop_actions,
        "create_system_desktop_adapter",
        lambda: calls.append(("resolve",)) or driver,
    )
    adapter = SystemDesktopActionAdapter()
    assert adapter._resolved is None
    assert calls == []
    assert adapter.discover(limit=3) == [target]
    assert adapter.focus(target, fence) is completed
    assert adapter.request_close(target, fence) is requested
    assert calls == [
        ("resolve",), ("discover", {"limit": 3}),
        ("focus", (target, fence)), ("close", (target, fence)),
    ]


def test_system_adapter_failed_resolution_remains_unresolved(monkeypatch):
    error = DesktopActionError("DA_X11_UNAVAILABLE", "unavailable")
    monkeypatch.setattr(desktop_actions, "create_system_desktop_adapter", lambda: (_ for _ in ()).throw(error))
    adapter = SystemDesktopActionAdapter()
    for _ in range(2):
        with pytest.raises(DesktopActionError) as caught:
            adapter.discover()
        assert caught.value is error
        assert adapter._resolved is None


@pytest.mark.parametrize("method,args", [
    ("list_windows", ()), ("focus_window", ("7",)), ("close_window", ("7",)),
])
def test_legacy_raw_window_actions_stay_closed(method, args):
    adapter = SystemDesktopActionAdapter()
    with pytest.raises(DesktopActionError) as caught:
        getattr(adapter, method)(*args)
    assert caught.value.code == "DA_HOST_BINDING_REQUIRED"
    assert adapter._resolved is None


@pytest.mark.parametrize("name,platform,expected", [
    ("nt", "win32", "windows"),
    ("posix", "linux", "x11"),
    ("posix", "darwin", "DA_PLATFORM_UNSUPPORTED"),
])
def test_original_factory_platform_selection(monkeypatch, name, platform, expected):
    monkeypatch.setattr(desktop_actions, "os", SimpleNamespace(name=name))
    monkeypatch.setattr(desktop_actions, "sys", SimpleNamespace(platform=platform))
    monkeypatch.setattr(desktop_actions, "WindowsDesktopActionAdapter", lambda: "windows")
    monkeypatch.setattr(desktop_actions, "X11DesktopActionAdapter", lambda: "x11")
    if expected.startswith("DA_"):
        with pytest.raises(DesktopActionError) as caught:
            desktop_actions.create_system_desktop_adapter()
        assert caught.value.code == expected
    else:
        assert desktop_actions.create_system_desktop_adapter() == expected


@pytest.mark.parametrize("environment,code", [
    ({"XDG_SESSION_TYPE": "wayland", "DISPLAY": ":0"}, "DA_WAYLAND_UNSUPPORTED"),
    ({}, "DA_X11_UNAVAILABLE"),
    ({"XDG_SESSION_TYPE": "x11", "DISPLAY": ":0"}, "DA_X11_UNAVAILABLE"),
])
def test_x11_session_rejections(monkeypatch, environment, code):
    monkeypatch.setattr(native, "os", SimpleNamespace(environ=environment))
    monkeypatch.setattr(native.ctypes.util, "find_library", lambda _name: None)
    with pytest.raises(DesktopActionError) as caught:
        native.X11DesktopActionAdapter()
    assert caught.value.code == code


@pytest.mark.parametrize("method", ["focus", "request_close"])
def test_windows_stop_fence_prevents_native_action(method):
    adapter = native.WindowsDesktopActionAdapter.__new__(native.WindowsDesktopActionAdapter)
    target = desktop_actions.NativeWindowTarget(7, "Window", "App", "identity")
    adapter._revalidate = lambda _target: target
    adapter._user32 = SimpleNamespace()  # Any native access would fail this test.
    with pytest.raises(DesktopActionError) as caught:
        getattr(adapter, method)(target, _fence(stopped=True))
    assert caught.value.code == "DA_EMERGENCY_STOPPED"


@pytest.mark.parametrize("adapter_class", [
    native.WindowsDesktopActionAdapter, native.X11DesktopActionAdapter,
])
@pytest.mark.parametrize("fingerprint,code", [
    (None, "DA_TARGET_GONE"), ("changed", "DA_TARGET_RECYCLED"),
])
def test_native_target_identity_is_revalidated(adapter_class, fingerprint, code):
    adapter = adapter_class.__new__(adapter_class)
    target = desktop_actions.NativeWindowTarget(7, "Window", "App", "identity")
    adapter._target = lambda _window: (
        desktop_actions.NativeWindowTarget(7, "Window", "App", fingerprint)
        if fingerprint is not None else None
    )
    with pytest.raises(DesktopActionError) as caught:
        adapter._revalidate(target)
    assert caught.value.code == code


def test_original_module_directly_exports_adapter_boundary():
    for name in (
        "DesktopActionAdapter", "DesktopActionError", "DesktopActionStopFence",
        "NativeDesktopResult", "NativeWindowTarget", "SystemDesktopActionAdapter",
        "WindowDescriptor", "WindowsDesktopActionAdapter", "X11DesktopActionAdapter",
        "create_system_desktop_adapter",
    ):
        assert hasattr(desktop_actions, name)
    for name in (
        "DesktopActionAdapter", "DesktopActionError", "DesktopActionStopFence",
        "NativeDesktopResult", "NativeWindowTarget", "WindowDescriptor",
        "WindowsDesktopActionAdapter", "X11DesktopActionAdapter",
    ):
        assert getattr(desktop_actions, name) is getattr(native, name)
    controller = desktop_actions.DesktopActionController()
    assert type(controller.adapter) is SystemDesktopActionAdapter
    assert controller.adapter._resolved is None
