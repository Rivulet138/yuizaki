from __future__ import annotations

import pytest
from modules.llm import client
from modules.llm.generation_request import (
    _apply_generation_options,
    _effective_model_budget,
    _should_retry_empty_reasoning_response,
)


def test_client_keeps_direct_generation_request_exports() -> None:
    assert client._apply_generation_options is _apply_generation_options


def test_effective_budget_keeps_unregistered_gateway_values() -> None:
    assert _effective_model_budget(
        "unlisted-test-model", 0, 512, "max_output_tokens", provider="custom", log_clamp=False
    ) == 1
    assert _effective_model_budget(
        "unlisted-test-model", None, 512, "max_output_tokens", provider="custom", log_clamp=False
    ) == 512


@pytest.mark.parametrize(
    ("max_output_tokens", "choice", "expected"),
    [
        (128, {"finish_reason": "length", "message": {"reasoning_content": "analysis"}}, True),
        (256, {"finish_reason": "length", "message": {"reasoning_content": "analysis"}}, False),
        (128, {"finish_reason": "stop", "message": {"reasoning_content": "analysis"}}, False),
        (128, {"finish_reason": "length", "message": {"content": "answer", "reasoning_content": "analysis"}}, False),
    ],
)
def test_empty_reasoning_retry_predicate(max_output_tokens, choice, expected) -> None:
    assert _should_retry_empty_reasoning_response(
        {"choices": [choice]}, max_output_tokens
    ) is expected
