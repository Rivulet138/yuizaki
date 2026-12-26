from __future__ import annotations

import asyncio
from collections.abc import Mapping

from modules.llm.client import LLMClient
from modules.tts.synthesizer import TTSClient


def _as_text(value: object, default: str = "") -> str:
    return value if isinstance(value, str) else default


def _tts_language_name(client: TTSClient) -> str:
    configured = _as_text(client.status_snapshot().get("configured_language"), "ja").strip().lower()
    return {
        "zh": "Chinese",
        "cn": "Chinese",
        "ja": "Japanese",
        "jp": "Japanese",
        "en": "English",
        "ko": "Korean",
        "auto": "Japanese",
    }.get(configured, configured or "Japanese")


async def _translate_tts_text(
    llm_client: LLMClient | None,
    text: str,
    *,
    target_language: str,
    model: str | None = None,
) -> str:
    source = text.strip()
    if not source:
        return ""
    if llm_client is None:
        raise RuntimeError("LLM client is unavailable for TTS translation")

    result = await asyncio.wait_for(
        llm_client.complete_chat(
            [
                {
                    "role": "system",
                    "content": (
                        f"You are a speech translation engine. Translate the entire input into natural, accurate {target_language}. "
                        "Do not summarize or explain. Preserve text that is already in the target language. "
                        "人名、製品名、数字、URL、コードは必要以上に変更せず、翻訳結果だけを出力してください。"
                    ),
                },
                {"role": "user", "content": source},
            ],
            max_output_tokens=min(8192, max(512, len(source) * 2)),
            model=model,
            temperature=0.1,
        ),
        timeout=45,
    )
    translated = _as_text(result.get("reply") if isinstance(result, Mapping) else None).strip()
    if not translated:
        raise RuntimeError("TTS translation returned empty text")
    return translated


async def _translate_tts_text_to_japanese(
    llm_client: LLMClient | None,
    text: str,
    *,
    model: str | None = None,
) -> str:
    return await _translate_tts_text(
        llm_client,
        text,
        target_language="Japanese",
        model=model,
    )
