"""Per-turn overrides from a workspace's companion voice profile."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class CompanionVoiceOverride:
    ref_audio: str | None = None
    ref_text: str | None = None
    lang: str | None = None

    @classmethod
    def from_profile(cls, profile: object) -> CompanionVoiceOverride | None:
        if not isinstance(profile, dict):
            return None

        def read_text(key: str) -> str | None:
            value = profile.get(key)
            return (value.strip() or None) if isinstance(value, str) else None

        ref_audio = read_text("ref_audio")
        ref_text = read_text("ref_text")
        lang = read_text("lang")
        if lang not in ("zh", "ja", "en", "auto"):
            lang = None
        if ref_audio or ref_text or lang:
            return cls(ref_audio=ref_audio, ref_text=ref_text, lang=lang)
        return None
