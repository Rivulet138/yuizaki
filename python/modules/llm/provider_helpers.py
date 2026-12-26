"""Provider payload/response conversion and streaming helpers for the LLM client."""

import json
import re
from collections.abc import AsyncIterator, Mapping
from typing import Any

import httpx

from ..core.config import config
from .context_window import message_content_to_text
from .generation_parameters import filter_generation_parameters


def _openai_image_url_to_claude_block(
    block: Mapping[str, Any],
) -> dict[str, Any] | None:
    raw_image_url = block.get("image_url") or block.get("input_image")
    url = ""
    if isinstance(raw_image_url, Mapping):
        url = str(raw_image_url.get("url") or raw_image_url.get("image_url") or "")
    elif isinstance(raw_image_url, str):
        url = raw_image_url
    if not url:
        return None

    data_url_match = re.match(
        r"^data:(image/[A-Za-z0-9.+-]+);base64,(.+)$", url, flags=re.DOTALL
    )
    if data_url_match:
        media_type, data = data_url_match.groups()
        return {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": media_type,
                "data": data,
            },
        }
    if url.startswith(("http://", "https://")):
        return {"type": "image", "source": {"type": "url", "url": url}}
    return None


def _message_content_to_claude_content(content: Any) -> str | list[dict[str, Any]]:
    if not isinstance(content, list):
        return message_content_to_text(content)

    image_blocks: list[dict[str, Any]] = []
    text_blocks: list[dict[str, Any]] = []
    for block in content:
        if not isinstance(block, Mapping):
            continue
        block_type = block.get("type")
        if block_type in {"image_url", "input_image"}:
            image_block = _openai_image_url_to_claude_block(block)
            if image_block is not None:
                image_blocks.append(image_block)
        elif block_type == "image":
            image_blocks.append(dict(block))
        elif block_type == "text":
            text = str(block.get("text") or "").strip()
            if text:
                text_blocks.append({"type": "text", "text": text})

    converted = [*image_blocks, *text_blocks]
    if converted:
        return converted
    return message_content_to_text(content)


def _openai_block_to_gemini_part(block: Mapping[str, Any]) -> dict[str, Any] | None:
    block_type = block.get("type")
    if block_type == "text":
        text = str(block.get("text") or "")
        return {"text": text} if text else None
    if block_type not in {"image_url", "input_image"}:
        return None
    raw_image = block.get("image_url") or block.get("input_image")
    url = raw_image.get("url") if isinstance(raw_image, Mapping) else raw_image
    if not isinstance(url, str):
        return None
    match = re.match(r"^data:(image/[A-Za-z0-9.+-]+);base64,(.+)$", url, flags=re.DOTALL)
    if match:
        mime_type, data = match.groups()
        return {"inlineData": {"mimeType": mime_type, "data": data}}
    if url.startswith(("http://", "https://")):
        return {"fileData": {"mimeType": "image/*", "fileUri": url}}
    return None


def _message_content_to_gemini_parts(content: Any) -> list[dict[str, Any]]:
    if not isinstance(content, list):
        text = message_content_to_text(content)
        return [{"text": text}] if text else []
    parts: list[dict[str, Any]] = []
    for raw_block in content:
        if isinstance(raw_block, Mapping):
            part = _openai_block_to_gemini_part(raw_block)
            if part is not None:
                parts.append(part)
    return parts


def _messages_to_gemini_payload(body: dict[str, Any]) -> dict[str, Any]:
    body = dict(body)
    caps = filter_generation_parameters(body, "gemini")
    system_parts: list[dict[str, Any]] = []
    contents: list[dict[str, Any]] = []
    for message in body.get("messages") or []:
        if not isinstance(message, Mapping):
            continue
        role = str(message.get("role") or "user")
        parts = _message_content_to_gemini_parts(message.get("content"))
        if role == "system":
            system_parts.extend(parts)
            continue
        if role == "tool":
            tool_text = message_content_to_text(message.get("content"))
            parts = [{"text": tool_text}] if tool_text else []
            role = "user"
        if role == "assistant":
            role = "model"
        if parts:
            contents.append(
                {"role": role if role in {"user", "model"} else "user", "parts": parts}
            )

    generation_config: dict[str, Any] = {}
    for source, target in (
        ("temperature", "temperature"),
        ("top_p", "topP"),
        ("top_k", "topK"),
        (caps["outputTokenField"], "maxOutputTokens"),
    ):
        if body.get(source) is not None:
            generation_config[target] = body[source]
    effort = body.get("reasoning_effort")
    if effort:
        if caps["reasoningTransport"] == "gemini_thinking_level":
            generation_config["thinkingConfig"] = {"thinkingLevel": effort}
        elif caps["reasoningTransport"] == "gemini_thinking_budget":
            generation_config["thinkingConfig"] = {
                "thinkingBudget": {
                    "none": 0,
                    "low": 1024,
                    "medium": 8192,
                    "high": 24576,
                }[effort],
            }
    payload: dict[str, Any] = {
        "contents": contents or [{"role": "user", "parts": [{"text": "ping"}]}]
    }
    if system_parts:
        payload["systemInstruction"] = {"parts": system_parts}
    if generation_config:
        payload["generationConfig"] = generation_config
    tools: list[dict[str, Any]] = []
    for tool in body.get("tools") or []:
        function = tool.get("function") if isinstance(tool, Mapping) else None
        if not isinstance(function, Mapping) or not function.get("name"):
            continue
        tools.append(
            {
                "name": str(function["name"]),
                "description": str(function.get("description") or ""),
                "parameters": function.get("parameters")
                or {"type": "object", "properties": {}},
            }
        )
    if tools:
        payload["tools"] = [{"functionDeclarations": tools}]
    return payload


def _gemini_response_to_chat_completion(data: Mapping[str, Any]) -> dict[str, Any]:
    parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
    text_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    for index, part in enumerate(parts):
        if not isinstance(part, Mapping):
            continue
        if part.get("text"):
            text_parts.append(str(part["text"]))
        function_call = part.get("functionCall")
        if isinstance(function_call, Mapping) and function_call.get("name"):
            tool_calls.append({
                "id": f"gemini-call-{index}",
                "type": "function",
                "function": {
                    "name": str(function_call["name"]),
                    "arguments": json.dumps(function_call.get("args") or {}, ensure_ascii=False),
                },
            })
    return {"choices": [{"message": {"content": "".join(text_parts), "tool_calls": tool_calls}}]}


async def _iter_gemini_text_deltas(resp: httpx.Response) -> AsyncIterator[str]:
    async for raw_line in resp.aiter_lines():
        data_str = _parse_sse_data(raw_line)
        if data_str is None:
            continue
        data = json.loads(data_str)
        parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
        for part in parts:
            if isinstance(part, Mapping) and part.get("text"):
                yield str(part["text"])


def _messages_to_claude_payload(body: dict[str, Any]) -> dict[str, Any]:
    body = dict(body)
    caps = filter_generation_parameters(body, "claude")
    system_parts: list[str] = []
    claude_messages: list[dict[str, Any]] = []
    for message in body.get("messages") or []:
        if not isinstance(message, dict):
            continue
        role = str(message.get("role") or "user")
        content = message.get("content")
        if role == "system":
            content_text = message_content_to_text(content)
            if content_text:
                system_parts.append(content_text)
            continue
        if role == "tool":
            tool_call_id = str(message.get("tool_call_id") or "").strip()
            if not tool_call_id:
                continue
            claude_messages.append(
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "tool_result",
                            "tool_use_id": tool_call_id,
                            "content": message_content_to_text(content),
                        }
                    ],
                }
            )
            continue

        claude_content = _message_content_to_claude_content(content)
        if role == "assistant" and isinstance(message.get("tool_calls"), list):
            blocks: list[dict[str, Any]] = []
            if isinstance(claude_content, str) and claude_content.strip():
                blocks.append({"type": "text", "text": claude_content.strip()})
            elif isinstance(claude_content, list):
                blocks.extend(
                    block for block in claude_content if isinstance(block, dict)
                )
            for tool_call in message["tool_calls"]:
                if not isinstance(tool_call, dict):
                    continue
                function = tool_call.get("function") or {}
                if not isinstance(function, dict):
                    continue
                name = str(function.get("name") or "").strip()
                tool_use_id = str(tool_call.get("id") or "").strip()
                if not name or not tool_use_id:
                    continue
                raw_arguments = function.get("arguments") or "{}"
                try:
                    arguments = (
                        json.loads(raw_arguments)
                        if isinstance(raw_arguments, str)
                        else raw_arguments
                    )
                except json.JSONDecodeError:
                    arguments = {}
                if not isinstance(arguments, dict):
                    arguments = {}
                blocks.append(
                    {
                        "type": "tool_use",
                        "id": tool_use_id,
                        "name": name,
                        "input": arguments,
                    }
                )
            claude_content = blocks
        if isinstance(claude_content, str):
            claude_content = claude_content.strip()
        if not claude_content:
            continue
        if role == "assistant":
            claude_role = "assistant"
        else:
            claude_role = "user"
        claude_messages.append({"role": claude_role, "content": claude_content})

    payload: dict[str, Any] = {
        "model": body.get("model"),
        "messages": claude_messages or [{"role": "user", "content": "ping"}],
        "max_tokens": int(
            body.get("max_tokens")
            or body.get("max_completion_tokens")
            or config.llm.default_max_output_tokens
            or 2048
        ),
    }
    if system_parts:
        payload["system"] = "\n\n".join(system_parts)
    if "temperature" in body:
        payload["temperature"] = body["temperature"]
    if "top_p" in body:
        payload["top_p"] = body["top_p"]
    if "top_k" in body:
        payload["top_k"] = body["top_k"]
    effort = body.get("reasoning_effort")
    transport = caps["reasoningTransport"]
    if effort and transport == "claude_thinking_budget":
        if effort == "none":
            payload["thinking"] = {"type": "disabled"}
        elif payload["max_tokens"] > 1024:
            payload["thinking"] = {
                "type": "enabled",
                "budget_tokens": min(
                    {"low": 1024, "medium": 4096, "high": 8192}[effort],
                    payload["max_tokens"] - 1,
                ),
            }
    elif effort:
        payload["output_config"] = {"effort": effort}
        if transport == "claude_adaptive_effort":
            payload["thinking"] = {"type": "adaptive"}
    tools: list[dict[str, Any]] = []
    for tool in body.get("tools") or []:
        if not isinstance(tool, dict):
            continue
        function = tool.get("function") or {}
        if not isinstance(function, dict):
            continue
        name = str(function.get("name") or "").strip()
        if not name:
            continue
        input_schema = function.get("parameters")
        if not isinstance(input_schema, dict):
            input_schema = {"type": "object", "properties": {}}
        converted: dict[str, Any] = {"name": name, "input_schema": input_schema}
        description = str(function.get("description") or "").strip()
        if description:
            converted["description"] = description
        tools.append(converted)
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = {"type": "auto"}
    return payload


def _claude_text_from_response(data: dict[str, Any]) -> str:
    parts: list[str] = []
    for item in data.get("content") or []:
        if isinstance(item, dict) and item.get("type") == "text":
            parts.append(str(item.get("text") or ""))
    return "".join(parts).strip()


def _claude_response_to_chat_completion(data: dict[str, Any]) -> dict[str, Any]:
    tool_calls: list[dict[str, Any]] = []
    for item in data.get("content") or []:
        if not isinstance(item, dict) or item.get("type") != "tool_use":
            continue
        name = str(item.get("name") or "").strip()
        tool_use_id = str(item.get("id") or "").strip()
        if not name or not tool_use_id:
            continue
        tool_input = item.get("input")
        if not isinstance(tool_input, dict):
            tool_input = {}
        tool_calls.append({
            "id": tool_use_id,
            "type": "function",
            "function": {
                "name": name,
                "arguments": json.dumps(tool_input, ensure_ascii=False, separators=(",", ":")),
            },
        })
    return {
        "choices": [{
            "message": {
                "role": "assistant",
                "content": _claude_text_from_response(data),
                "tool_calls": tool_calls,
            },
        }],
        "raw_provider_response": data,
    }

def _parse_sse_data(line: str) -> str | None:
    """Parse SSE data line. Returns the JSON string or None."""
    if not line.startswith("data:"):
        return None
    data_str = line[5:].strip()
    if data_str == "[DONE]":
        return None
    return data_str


async def _iter_claude_text_deltas(resp: httpx.Response) -> AsyncIterator[str]:
    """Yield text deltas from Anthropic Messages API SSE events."""
    async for raw_line in resp.aiter_lines():
        data_str = _parse_sse_data(raw_line)
        if data_str is None:
            continue

        event = json.loads(data_str)
        event_type = event.get("type")
        if event_type == "content_block_delta":
            delta = event.get("delta") or {}
            if isinstance(delta, dict) and delta.get("type") == "text_delta":
                text = delta.get("text")
                if text:
                    yield str(text)
        elif event_type == "error":
            error = event.get("error") or {}
            if isinstance(error, dict):
                message = error.get("message") or error.get("type") or error
            else:
                message = error
            raise RuntimeError(f"Claude stream error: {message}")
