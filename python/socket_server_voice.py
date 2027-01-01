from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping
from typing import cast

from modules.llm.client import LLMClient
from modules.tts.companion_voice import CompanionVoiceOverride
from modules.tts.synthesizer import TTSClient

logger = logging.getLogger("socket-server")


def _as_text(value: object, default: str = "") -> str:
    return value if isinstance(value, str) else default


def _tts_language_name(client: TTSClient, voice: CompanionVoiceOverride | None) -> str | None:
    configured = voice.lang if voice else None
    if configured is None:
        configured = _as_text(client.status_snapshot().get("configured_language"), "ja").strip().lower()
    if configured == "auto":
        return None
    return {
        "zh": "Chinese",
        "cn": "Chinese",
        "ja": "Japanese",
        "jp": "Japanese",
        "en": "English",
        "ko": "Korean",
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


def schedule_voice_turn_preparation(
    llm_client: LLMClient | None,
    tts_client: TTSClient | None,
    voice_prepare_tasks: set[asyncio.Task[None]],
) -> None:
    """Warm voice dependencies beside ASR without delaying audio ingestion."""
    if llm_client is not None:
        schedule_preconnect = getattr(llm_client, "schedule_preconnect", None)
        if callable(schedule_preconnect):
            try:
                schedule_preconnect()
            except Exception as exc:  # pragma: no cover - defensive provider boundary  # noqa: BLE001
                logger.debug("[SIO] LLM voice preconnect could not be queued: %s", exc)

    warmup = getattr(tts_client, "warmup", None) if tts_client is not None else None
    if not callable(warmup):
        return
    warmup_async = cast(Callable[..., Awaitable[bool]], warmup)

    async def _warm_tts() -> None:
        try:
            await warmup_async(background=True)
        except Exception as exc:  # noqa: BLE001
            logger.debug("[SIO] TTS voice warmup failed: %s", exc)

    task = asyncio.create_task(_warm_tts(), name="voice-turn-tts-warmup")
    voice_prepare_tasks.add(task)
    task.add_done_callback(voice_prepare_tasks.discard)
