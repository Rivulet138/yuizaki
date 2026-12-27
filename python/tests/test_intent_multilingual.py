from __future__ import annotations

import pytest
from modules.agent.interpret import interpret_user_text
from modules.agent.planner import Planner
from modules.agent.visual_intent import classify_visual_context_request


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Remind me in 10 minutes to drink water", "schedule"),
        ("\u0031\u0030\u5206\u5f8c\u306b\u6c34\u3092\u98f2\u3080\u3088\u3046\u306b\u901a\u77e5\u3057\u3066", "schedule"),
        ("\u6bce\u6642\u9593\u3001\u4f11\u61a9\u3092\u77e5\u3089\u305b\u3066", "schedule"),
        ("10\u5206\u949f\u540e\u63d0\u9192\u6211\u559d\u6c34", "schedule"),
        ("\u0031\u0030\u5206\u5f8c\u306b\u6c34\u3092\u98f2\u3080\u3088\u3046\u306b\u30ea\u30de\u30a4\u30f3\u30c9\u3057\u3066", "schedule"),
        ("Open the settings page", "task"),
    ],
)
def test_intent_interpretation_covers_supported_ui_languages(text: str, expected: str) -> None:
    result = interpret_user_text(text)
    assert result.intent == expected
    assert bool(Planner().plan(text, result).scheduled_steps) is (expected == "schedule")


@pytest.mark.parametrize(
    "text",
    [
        "Remind me why this function exists",
        "Notify me about the new features",
        "Alert me about the new features",
        "Remind me to drink water",
        "I finished in 10 minutes",
        "The meeting starts in 10 minutes",
        "\u0031\u0030\u5206\u5f8c\u306b\u6c34\u3092\u98f2\u307f\u307e\u3057\u305f",
    ],
)
def test_schedule_heuristic_ignores_non_requests(text: str) -> None:
    result = interpret_user_text(text)
    assert result.intent != "schedule"
    assert Planner().plan(text, result).scheduled_steps == []


@pytest.mark.parametrize(
    "text",
    [
        "\u753b\u9762\u306b\u4f55\u304c\u8868\u793a\u3055\u308c\u3066\u3044\u307e\u3059\u304b",
        "\u3053\u306e\u30da\u30fc\u30b8\u3092\u898b\u3066\u8aac\u660e\u3057\u3066",
        "\u30b9\u30af\u30ea\u30fc\u30f3\u3092\u78ba\u8a8d\u3057\u3066",
    ],
)
def test_visual_intent_recognizes_explicit_japanese_requests(text: str) -> None:
    decision = classify_visual_context_request(text)
    assert decision.requested is True
    assert decision.confidence >= 0.9
    assert decision.reason == "explicit_japanese_screen_request"


@pytest.mark.parametrize(
    "text",
    [
        "\u753b\u9762\u3092\u898b\u306a\u3044\u3067\u304f\u3060\u3055\u3044",
        "\u30b9\u30af\u30ea\u30fc\u30f3\u3092\u78ba\u8a8d\u3057\u306a\u3044\u3067",
        "\u3053\u306e\u753b\u9762\u3092\u898b\u306a\u304f\u3066\u3044\u3044\u3067\u3059",
    ],
)
def test_visual_intent_rejects_negative_japanese_requests(text: str) -> None:
    decision = classify_visual_context_request(text)
    assert decision.requested is False
    assert decision.confirmation_required is False
