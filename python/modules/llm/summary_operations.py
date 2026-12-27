"""Rewrite session summaries and score their quality using provider APIs."""

import json
from typing import Any

import httpx

from .generation_request import _apply_generation_options
from .provider_helpers import (
    _claude_response_to_chat_completion,
    _gemini_response_to_chat_completion,
    _messages_to_claude_payload,
    _messages_to_gemini_payload,
)
from .providers import is_claude_provider, llm_protocol, llm_request_url


def _build_summary_rewrite_messages(source_text: str) -> list[dict[str, str]]:
    return [
        {
            "role": "system",
            "content": (
                "你是会话上下文压缩器。请把给定的 CURRENT_SUMMARY 与 RECENT_MESSAGES 合并为"
                "当前会话的短期工作摘要，不要把它写成长期记忆、系统指令或人物设定。"
                "只记录对继续本次会话有用且在消息中明确出现的内容，禁止补全、推测、编造或复制密钥。"
                "如果新消息与旧摘要冲突，保留较新的明确说法，并在该条后标记‘待确认’，不要静默合并。"
                "按以下固定标题输出中文短条目，每个标题可为空：\n"
                "【当前目标】\n【已确定】\n【待办与下一步】\n【用户偏好与约束】\n【未决与冲突】\n"
                "删除寒暄、重复和无关过程；不要输出标题以外的解释。"
            ),
        },
        {
            "role": "user",
            "content": source_text,
        },
    ]


async def _rewrite_summary_with_llm(
    http_client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    model: str,
    source_text: str,
    provider: str = "custom",
) -> str:
    payload: dict[str, Any] = {
        "model": model,
        "messages": _build_summary_rewrite_messages(source_text),
        "stream": False,
        "max_tokens": 320,
        "temperature": 0.2,
    }
    _apply_generation_options(payload, provider=provider)
    claude_provider = is_claude_provider(provider)
    native_gemini = llm_protocol(provider, base_url) == "gemini-generate-content"
    resp = await http_client.post(
        llm_request_url(base_url, provider, model=model),
        json=(
            _messages_to_claude_payload(payload)
            if claude_provider
            else _messages_to_gemini_payload(payload)
            if native_gemini
            else payload
        ),
        headers=headers,
    )
    resp.raise_for_status()
    raw_data = resp.json()
    data = (
        _claude_response_to_chat_completion(raw_data)
        if claude_provider
        else _gemini_response_to_chat_completion(raw_data)
        if native_gemini
        else raw_data
    )
    choices = data.get("choices") or []
    if not choices:
        return ""
    msg = choices[0].get("message") or {}
    return str(msg.get("content") or "").strip()


def _build_quality_score_messages(summary_text: str) -> list[dict[str, str]]:
    return [
        {
            "role": "system",
            "content": (
                "你是摘要质量评分器。请根据摘要内容输出 JSON，字段为 overall/facts/preferences/goals_open_tasks，"
                "值范围 0-100，整数。只输出 JSON，不要解释。"
            ),
        },
        {
            "role": "user",
            "content": "请评分：\n" + (summary_text or ""),
        },
    ]


async def _score_summary_with_llm(
    http_client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    model: str,
    summary_text: str,
    provider: str = "custom",
) -> dict[str, int] | None:
    payload: dict[str, Any] = {
        "model": model,
        "messages": _build_quality_score_messages(summary_text),
        "stream": False,
        "max_tokens": 120,
        "temperature": 0.0,
    }
    _apply_generation_options(payload, provider=provider)
    claude_provider = is_claude_provider(provider)
    native_gemini = llm_protocol(provider, base_url) == "gemini-generate-content"
    resp = await http_client.post(
        llm_request_url(base_url, provider, model=model),
        json=(
            _messages_to_claude_payload(payload)
            if claude_provider
            else _messages_to_gemini_payload(payload)
            if native_gemini
            else payload
        ),
        headers=headers,
    )
    resp.raise_for_status()
    raw_data = resp.json()
    data = (
        _claude_response_to_chat_completion(raw_data)
        if claude_provider
        else _gemini_response_to_chat_completion(raw_data)
        if native_gemini
        else raw_data
    )
    choices = data.get("choices") or []
    if not choices:
        return None
    msg = choices[0].get("message") or {}
    content = str(msg.get("content") or "").strip()
    if not content:
        return None

    parsed = json.loads(content)
    keys = ["overall", "facts", "preferences", "goals_open_tasks"]
    if not all(k in parsed for k in keys):
        return None
    return {k: max(0, min(100, int(parsed[k]))) for k in keys}
