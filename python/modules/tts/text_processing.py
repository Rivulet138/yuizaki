from __future__ import annotations

import re


def _normalize_genie_language(language: str) -> str:
    normalized = (language or "").strip()
    language_map = {
        "zh": "Chinese",
        "cn": "Chinese",
        "chinese": "Chinese",
        "ja": "Japanese",
        "jp": "Japanese",
        "japanese": "Japanese",
        "en": "English",
        "english": "English",
        "ko": "Korean",
        "kr": "Korean",
        "korean": "Korean",
        "auto": "Japanese",
    }
    return language_map.get(normalized.lower(), normalized or "Japanese")


def _normalize_language_name(language: str) -> str:
    return _normalize_genie_language(language).strip().lower()


def _detect_text_language(text: str) -> str:
    """Best-effort language hint for Genie-TTS when settings are set to auto."""
    if any("\u3040" <= char <= "\u30ff" for char in text):
        return "Japanese"
    if any("\u4e00" <= char <= "\u9fff" for char in text):
        return "Chinese"
    if any(("A" <= char <= "Z") or ("a" <= char <= "z") for char in text):
        return "English"
    return "Japanese"


def _resolve_utterance_language(text: str, configured_language: str, fallback_language: str) -> str:
    if configured_language == "auto":
        return _detect_text_language(text)
    return fallback_language or "Japanese"


def _split_sentence_enabled(split: str) -> bool:
    normalized = (split or "").strip().lower()
    return normalized not in {"none", "off", "false", "disabled", "禁用", "不切分", "无切分"}


def _split_tts_segments(text: str, *, max_chars: int = 96) -> list[str]:
    """Create short, natural playback units without dropping punctuation."""
    normalized = re.sub(r"\s+", " ", text).strip()
    if not normalized:
        return []

    clauses = [part.strip() for part in re.split(r"(?<=[。！？!?；;])\s*|\n+", normalized) if part.strip()]
    segments: list[str] = []
    for clause in clauses or [normalized]:
        clause_segments: list[str] = []
        remaining = clause
        while len(remaining) > max_chars:
            split_at = max(remaining.rfind(mark, 0, max_chars + 1) for mark in ("，", ",", "、", " "))
            split_at = max_chars if split_at < max_chars // 2 else split_at + 1
            clause_segments.append(remaining[:split_at].strip())
            remaining = remaining[split_at:].strip()
        if remaining:
            if clause_segments and len(remaining) < 8 and len(clause_segments[-1]) + len(remaining) <= max_chars:
                clause_segments[-1] = f"{clause_segments[-1]}{remaining}"
            else:
                clause_segments.append(remaining)
        segments.extend(clause_segments)
    return segments


class StreamingSentenceBuffer:
    """Collect token deltas and release only complete, speakable sentence units."""

    _BOUNDARY = re.compile(r"[。！？!?；;\n]")

    def __init__(self, *, max_chars: int = 96) -> None:
        self._buffer = ""
        self._max_chars = max_chars

    def feed(self, text: str) -> list[str]:
        if text:
            self._buffer += text
        segments: list[str] = []
        matches = list(self._BOUNDARY.finditer(self._buffer))
        if matches:
            cut = matches[-1].end()
            completed = self._buffer[:cut]
            self._buffer = self._buffer[cut:]
            segments.extend(_split_tts_segments(completed, max_chars=self._max_chars))

        while len(self._buffer) > self._max_chars:
            split_at = max(
                self._buffer.rfind(mark, 0, self._max_chars + 1)
                for mark in ("，", ",", "、", " ")
            )
            if split_at < self._max_chars // 2:
                break
            split_at += 1
            segment = self._buffer[:split_at].strip()
            self._buffer = self._buffer[split_at:]
            if segment:
                segments.append(segment)
        return segments

    def flush(self) -> list[str]:
        remainder = self._buffer.strip()
        self._buffer = ""
        return _split_tts_segments(remainder, max_chars=self._max_chars) if remainder else []
