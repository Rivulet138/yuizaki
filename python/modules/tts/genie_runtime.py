"""Compatibility helpers for the Genie-TTS runtime."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from modules.tts.text_processing import _normalize_language_name

logger = logging.getLogger("yuizaki.tts")


def resolve_genie_character(
    *,
    requested_character: str,
    model_dir: str | None,
    language: str,
) -> str:
    configured = requested_character.strip()
    if configured:
        if not model_dir:
            from genie_tts.PredefinedCharacter import (
                CHARA_ALIAS_MAP,  # type: ignore[import-untyped]
            )

            return CHARA_ALIAS_MAP.get(configured.lower(), configured)
        return configured

    if model_dir:
        model_name = Path(model_dir).expanduser().resolve().name.strip()
        return model_name or "custom"

    try:
        from genie_tts.PredefinedCharacter import (  # type: ignore[import-untyped]
            CHARA_LANG,
        )
    except Exception as exc:
        raise ValueError("TTS Genie character is empty and predefined character metadata is unavailable") from exc

    if not isinstance(CHARA_LANG, dict) or not CHARA_LANG:
        raise ValueError("TTS Genie character is empty and no predefined characters were found")

    target_language = _normalize_language_name(language)
    for character_name, character_language in CHARA_LANG.items():
        if _normalize_language_name(str(character_language)) == target_language:
            return str(character_name)

    return str(next(iter(CHARA_LANG)))


def predefined_reference(character: str) -> tuple[str, str, str]:
    """Read the default prompt from the bundle loaded by Genie-TTS 2.0.2."""
    from genie_tts.PredefinedCharacter import CHARA_LANG  # type: ignore[import-untyped]

    bundle = Path("CharacterModels") / "v2ProPlus" / character
    prompt = json.loads((bundle / "prompt_wav.json").read_text(encoding="utf-8"))["Normal"]
    return str(bundle / "prompt_wav" / prompt["wav"]), prompt["text"], CHARA_LANG[character]


def test_text_for_language(language: str) -> str:
    normalized = (language or "").strip().lower()
    if normalized == "japanese":
        return "テストです"
    if normalized == "english":
        return "test"
    if normalized == "korean":
        return "테스트입니다"
    return "测试"


def generate_wav(
    genie_module: Any,
    character: str,
    text: str,
    wav_path: str,
    split_sentence: bool = True,
    language: str = "Japanese",
) -> None:
    output_path = Path(wav_path)
    output_path.unlink(missing_ok=True)
    kwargs = {
        "character_name": character,
        "text": text,
        "play": False,
        "split_sentence": split_sentence,
        "save_path": wav_path,
    }
    try:
        genie_module.tts(**kwargs, language=language)
    except TypeError as exc:
        if "language" not in str(exc):
            raise
        logger.warning(
            "Genie-TTS runtime does not support per-utterance language=%s; "
            "falling back to the loaded character language for text=%r",
            language,
            text[:80],
        )
        genie_module.tts(**kwargs)
    if hasattr(genie_module, "wait_for_playback_done"):
        genie_module.wait_for_playback_done()
    if not output_path.exists() or output_path.stat().st_size == 0:
        raise RuntimeError("Genie-TTS produced no WAV audio")
