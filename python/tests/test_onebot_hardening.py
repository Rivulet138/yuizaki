from __future__ import annotations

import pytest
from _onebot_test_support import WEBHOOK, TurnService, _client, _event, _registry
from modules.agent.turn_store import TurnCommitStore
from modules.system.message_connectors import MessageConnectorRegistry
from routes.connector_api import _message_from_snapshot, _message_snapshot


@pytest.mark.parametrize("post_type", ["message", "message_sent"])
@pytest.mark.parametrize("identity", ["user", "sender"])
def test_self_messages_are_ignored(post_type, identity) -> None:
    event = _event()
    event["post_type"] = post_type
    if identity == "user":
        event["user_id"] = "99"
    else:
        event["sender"]["user_id"] = "99"
    assert _registry().parse("qq", event) is None


@pytest.mark.parametrize("post_type", ["notice", "meta_event", "request", "", None, 1])
def test_nonmessage_posts_with_text_are_ignored(post_type) -> None:
    assert _registry().parse("qq", {**_event(), "post_type": post_type}) is None


def test_message_sent_from_other_user_and_generic_private_are_supported() -> None:
    registry = _registry()
    assert registry.parse("qq", {**_event(), "post_type": "message_sent"}) is not None
    generic = {"id": "generic-1", "user_id": "42", "text": "你好"}
    assert registry.parse("qq", generic).text == "你好"


@pytest.mark.parametrize("target,accepted", [("99", True), (99, True), ("all", False), ("42", False)])
def test_group_requires_at_self_but_private_does_not(target, accepted) -> None:
    registry = _registry()
    event = _event(group_id=7)
    event["message"][0]["data"]["qq"] = target
    message = registry.parse("qq", event)
    assert (message is not None) is accepted
    if message:
        assert message.text == "你好"
    event["message"].pop(0)
    assert registry.parse("qq", event) is None
    assert registry.parse("qq", _event()) is not None
    registry.update_config("qq", {"mentionRequired": False})
    assert registry.parse("qq", event) is not None


def test_prefixes_are_additional_required_triggers_and_strip_longest_match() -> None:
    registry = _registry(prefixes=["小", "小崎"])
    assert registry.parse("qq", _event()) is None
    event = _event(group_id=7)
    event["message"][-1]["data"]["text"] = "  小崎 你好 "
    assert registry.parse("qq", event).text == "你好"
    event["message"].pop(0)
    assert registry.parse("qq", event) is None  # A prefix cannot bypass mandatory @.
    registry.update_config("qq", {"mentionRequired": False})
    assert registry.parse("qq", event).text == "你好"
    event.pop("group_id")
    assert registry.parse("qq", event).text == "你好"
    event["message"][-1]["data"]["text"] = "你好小崎"
    assert registry.parse("qq", event) is None
    event["message"][-1]["data"]["text"] = "小崎"
    assert registry.parse("qq", event) is None


@pytest.mark.parametrize("segment,text", [("image", "[图片]"), ("record", "[语音]"), ("voice", "[语音]"), ("file", "[文件]")])
def test_pure_media_and_reply_metadata_survive_durable_envelope(segment, text) -> None:
    event = _event()
    event["message"] = [
        {"type": "reply", "data": {"id": 123, "text": "do not quote"}},
        {"type": segment, "data": {"file": "private-file", "text": "do not leak"}},
    ]
    message = _registry().parse("qq", event)
    assert message.text == text
    assert message.metadata["reply_id"] == "123"
    restored = _message_from_snapshot(_message_snapshot(message))
    assert restored == message


def test_reply_only_and_unknown_segments_do_not_become_prompt_text() -> None:
    event = _event()
    event["message"] = [{"type": "reply", "data": {"id": 12, "text": "hidden"}}]
    assert _registry().parse("qq", event) is None
    event["message"] = [{"type": "unknown", "data": {"text": "hidden"}}]
    assert _registry().parse("qq", event) is None


@pytest.mark.asyncio
async def test_auth_and_reply_metadata_are_preserved(tmp_path) -> None:
    service = TurnService()
    store = TurnCommitStore(tmp_path / "turns.sqlite3")
    event = _event()
    event["message"].insert(0, {"type": "reply", "data": {"id": "earlier"}})
    async with _client(_registry(), service, store) as client:
        denied = await client.post(WEBHOOK, json=event, headers={"Authorization": "Bearer wrong"})
        assert denied.status_code == 401
        assert store.connector_delivery("connector:qq:1") is None
        assert (await client.post(WEBHOOK, json=event)).json()["reply_sent"] is True
    assert service.requests[0].extra["connector_metadata"]["reply_id"] == "earlier"


def test_wechat_remains_generic_without_qq_event_filters() -> None:
    calls = []
    registry = MessageConnectorRegistry(env={}, http_post=lambda *args: calls.append(args) or {"ok": True})
    registry.update_config("wechat", {
        "bridgeUrl": "http://localhost:3000", "bridgeToken": "token", "bridgeProtocol": "onebot11",
    })
    event = {"id": "wx-1", "user_id": "42", "conversation_id": "group", "text": "hello"}
    message = registry.parse("wechat", event)
    assert message.text == "hello"
    registry.send_reply(message, "reply")
    assert calls[0][0] == "http://localhost:3000/send"
    assert registry.config_snapshot("wechat")["bridgeProtocol"] == "generic"


def test_fallback_id_disambiguates_same_second_session_and_content() -> None:
    registry = _registry()
    event = {**_event(), "time": 1000}
    event.pop("message_id")
    first = registry.parse("qq", event)
    assert first.event_id == registry.parse("qq", dict(event)).event_id
    other_user = registry.parse("qq", {**event, "user_id": 43, "sender": {"user_id": 43}})
    other_text = registry.parse("qq", {**event, "message": "different"})
    assert len({first.event_id, other_user.event_id, other_text.event_id}) == 3


@pytest.mark.parametrize("target,accepted", [("99", True), ("all", False), ("42", False)])
def test_cq_string_mentions_media_and_escaping(target, accepted) -> None:
    event = _event(group_id=7)
    event["message"] = (
        f"[CQ:at,qq={target}]你好[CQ:image,file=a,bad=x]"
        "[CQ:record,file=x]&#91;literal&#93;&amp;[CQ:reply,id=a&#44;b]"
    )
    message = _registry().parse("qq", event)
    assert (message is not None) is accepted
    if message:
        assert message.text == "你好[图片][语音][literal]&"
        assert message.metadata["reply_id"] == "a,b"
    event["message"] = "&#91;CQ:at,qq=99&#93;literal"
    assert _registry().parse("qq", event) is None


@pytest.mark.parametrize("group_id", [None, 7])
def test_onebot11_reply_cq_codes_remain_literal_text(group_id) -> None:
    registry = _registry()
    calls = []
    registry._http_post = lambda *args: calls.append(args) or {"status": "ok", "retcode": 0}
    message = registry.parse("qq", _event(group_id=group_id))
    reply = "Example: [CQ:at,qq=all][CQ:image,file=file:///private.png]"
    assert registry.send_reply(message, reply)["sent"] is True
    payload = calls[0][2]
    assert payload["message"] == reply
    assert payload["auto_escape"] is True
