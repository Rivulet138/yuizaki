from __future__ import annotations

from socket_server import DesktopPetSocketServer


def _envelope(action_type: str) -> dict[str, object]:
    return {
        "actions": [
            {
                "type": action_type,
                "payload": [
                    {"id": "mem-1", "text": "用户喜欢安静的提醒", "layer": "profile", "score": 0.91}
                ],
            }
        ]
    }


def test_visible_message_metadata_persists_current_memory_trace() -> None:
    tools, memories = DesktopPetSocketServer._visible_message_metadata(_envelope("memory_trace"))

    assert tools == []
    assert memories == [
        {"id": "mem-1", "text": "用户喜欢安静的提醒", "layer": "profile", "score": 0.91}
    ]


def test_visible_message_metadata_accepts_legacy_memory_citation() -> None:
    tools, memories = DesktopPetSocketServer._visible_message_metadata(_envelope("memory_citation"))

    assert tools == []
    assert memories[0]["id"] == "mem-1"

def test_visible_message_metadata_flattens_nested_tool_steps_and_rejects_invalid_memory_scores() -> None:
    tools, memories = DesktopPetSocketServer._visible_message_metadata({
        "actions": [
            {
                "type": "tool_trace",
                "payload": [{
                    "step_results": [
                        {"step_id": "step-1", "name": "search", "success": True},
                        {"step_id": "step-2", "tool": "write", "success": False, "error": "denied"},
                    ]
                }],
            },
            {"type": "memory_trace", "payload": "invalid"},
            {
                "type": "memory_citation",
                "payload": [
                    {"id": "bad-nan", "text": "bad", "score": float("nan")},
                    {"id": "bad-inf", "text": "bad", "score": float("inf")},
                    {"id": "missing-score", "text": "usable"},
                    {"id": "bad-type", "text": "bad", "score": "0.4"},
                    {"id": "bad-overflow", "text": "bad", "score": 10**10000},
                ],
            },
        ]
    })

    assert tools == [
        {"id": "step-1", "title": "search", "status": "completed", "tool": "search"},
        {"id": "step-2", "title": "write", "status": "failed", "tool": "write", "error": "denied"},
    ]
    assert memories == [{"id": "missing-score", "text": "usable"}]


def test_visible_message_metadata_rejects_non_object_envelopes() -> None:
    assert DesktopPetSocketServer._visible_message_metadata(None) == ([], [])
    assert DesktopPetSocketServer._visible_message_metadata({"actions": {}}) == ([], [])
