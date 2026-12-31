"""Encode a short synthesized clip for the settings preview response."""

import base64

MAX_PREVIEW_WAV_BYTES = 2 * 1024 * 1024


def encode_preview_wav(audio: bytes) -> str:
    if len(audio) > MAX_PREVIEW_WAV_BYTES:
        raise ValueError("TTS preview audio is too large")
    if len(audio) <= 44 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
        raise ValueError("TTS provider did not return playable WAV audio")
    return base64.b64encode(audio).decode("ascii")
