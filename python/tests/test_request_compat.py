"""Regression coverage for request compatibility and legacy client imports."""

from copy import deepcopy

import pytest
from modules.llm import client, request_compat


@pytest.mark.parametrize(
    "name",
    [
        "_GENERATION_COMPAT_MAX_RETRIES",
        "_OPTIONAL_GENERATION_FIELDS",
        "_SECRET_TEXT_PATTERNS",
        "_STRUCTURED_OUTPUT_FIELD_MARKERS",
        "_UNSUPPORTED_FIELD_MARKERS",
        "_UNSUPPORTED_MULTIMODAL_MARKERS",
        "_GENERIC_GENERATION_FIELD_MARKERS",
        "_mentions_field",
        "_looks_like_unsupported_field_error",
        "_looks_like_generic_generation_field_error",
        "_generation_compat_retry_body",
        "_structured_output_compat_retry_body",
        "_content_has_multimodal_blocks",
        "_messages_have_multimodal_blocks",
        "_looks_like_unsupported_multimodal_error",
        "_strip_multimodal_content",
        "_multimodal_compat_retry_body",
        "_apply_pet_control_response_format",
        "redact_error_text",
    ],
)
def test_client_reexports_request_compatibility_names(name):
    assert getattr(client, name) is getattr(request_compat, name)


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (
            "Unsupported temperature",
            {"model": "custom", "top_p": 0.8, "max_tokens": 32},
        ),
        ("Unknown field", {"model": "custom", "max_tokens": 32}),
        (
            "Unsupported max_tokens, use max_completion_tokens",
            {
                "model": "custom",
                "temperature": 0.5,
                "top_p": 0.8,
                "max_completion_tokens": 32,
            },
        ),
        (
            "Unsupported max_tokens",
            {"model": "custom", "temperature": 0.5, "top_p": 0.8},
        ),
        ("Rate limit exceeded", None),
        ("Unsupported model", None),
    ],
)
def test_generation_retry_preserves_original_body(error, expected):
    body = {"model": "custom", "temperature": 0.5, "top_p": 0.8, "max_tokens": 32}
    original = deepcopy(body)
    assert client._generation_compat_retry_body(body, error) == expected
    assert body == original


@pytest.mark.parametrize("retry", ["structured", "multimodal"])
def test_retry_preserves_payload_and_redacts_warning(retry, caplog):
    body = {
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "Describe this"},
                    {
                        "type": "image_url",
                        "image_url": {"url": "data:image/png;base64,abc"},
                    },
                ],
            },
            {"role": "assistant", "content": "Previous answer"},
        ],
    }
    original = deepcopy(body)
    error = "Unsupported response_format and image_url api_key=sk-secret123456"
    helper = (
        client._structured_output_compat_retry_body
        if retry == "structured"
        else client._multimodal_compat_retry_body
    )
    result = helper(body, error)
    assert body == original
    assert result is not None and result is not body
    assert "sk-secret123456" not in caplog.text
    assert "<redacted>" in caplog.text
    assert caplog.records[-1].name == "yuizaki.llm"
    if retry == "structured":
        assert result == {"messages": body["messages"]}
    else:
        assert result["response_format"] == body["response_format"]
        assert result["messages"][0]["content"] == (
            "Describe this\n\n"
            "[Live screen frame omitted: the configured model or provider rejected image input. "
            "Do not infer visual details from pixels in this response.]"
        )
        assert result["messages"][1] == body["messages"][1]


@pytest.mark.parametrize(
    "helper, body, error",
    [
        ("_structured_output_compat_retry_body", {}, "Unsupported schema"),
        (
            "_structured_output_compat_retry_body",
            {"response_format": {}},
            "Unauthorized schema",
        ),
        (
            "_structured_output_compat_retry_body",
            {"response_format": {}},
            "Unknown model",
        ),
        ("_multimodal_compat_retry_body", {"messages": []}, "Unsupported image"),
        ("_multimodal_compat_retry_body", {"messages": []}, "Rate limit exceeded"),
    ],
)
def test_irrelevant_errors_or_payloads_do_not_retry(helper, body, error):
    assert getattr(client, helper)(body, error) is None


@pytest.mark.parametrize("block_type", ["image_url", "image", "input_image"])
def test_multimodal_detection_and_text_stripping(block_type):
    content = [{"type": "text", "text": "Question"}, {"type": block_type}]
    assert client._content_has_multimodal_blocks(content)
    assert client._messages_have_multimodal_blocks(
        [{"role": "user", "content": content}]
    )
    assert client._strip_multimodal_content(content).startswith(
        "Question\n\n[Live screen"
    )
    assert not client._content_has_multimodal_blocks("plain text")
    assert not client._messages_have_multimodal_blocks(None)


def test_pet_control_response_format_and_explicit_secret_redaction():
    body = {"model": "custom"}
    client._apply_pet_control_response_format(body, None)
    client._apply_pet_control_response_format(body, {})
    assert body == {"model": "custom"}
    client._apply_pet_control_response_format(body, {"emotions": ["happy"]})
    assert body["response_format"]["json_schema"]["strict"] is True
    assert (
        client.redact_error_text("echo short-secret", secrets=["short-secret"])
        == "echo <redacted>"
    )
    assert (
        client.redact_error_text(
            "echo short-secret", limit=10, secrets=["short-secret"]
        )
        == "echo <reda"
    )
