import base64
import io
import json
import wave
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from modules.tts.openai_compatible import OpenAICompatibleTTSClient
from modules.tts.synthesizer import TTSClient

PCM = b"\x01\x00\xff\xff" * 32


def wav_bytes(rate: int) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        output.writeframes(PCM)
    return buffer.getvalue()


def assert_preview(result: dict, rate: int) -> None:
    assert result["ok"] is True
    assert "audio_wav_base64" not in result["runtime"]
    with wave.open(io.BytesIO(base64.b64decode(result["audio_wav_base64"])), "rb") as preview:
        assert preview.getframerate() == rate
        assert preview.getnchannels() == 1
        assert preview.readframes(preview.getnframes()) == PCM


@pytest.mark.asyncio
async def test_genie_preview_synthesizes_with_current_voice_after_warmup() -> None:
    generated: list[Path] = []

    def tts(**kwargs):
        assert kwargs["character_name"] == "test-role"
        assert kwargs["language"] == "Japanese"
        assert kwargs["play"] is False
        path = Path(kwargs["save_path"])
        path.write_bytes(wav_bytes(32000))
        generated.append(path)

    client = TTSClient(genie_character="test-role", language="ja")
    client._genie = SimpleNamespace(tts=tts)
    client._available = True
    assert await client.warmup() is True
    assert_preview(await client.test_connection(), 32000)
    assert len(generated) == 2
    assert all(not path.exists() for path in generated)


@pytest.mark.asyncio
@pytest.mark.parametrize("response_format", ["pcm", "wav"])
async def test_remote_preview_uses_current_format_and_one_request(response_format: str) -> None:
    requests: list[dict] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(200, content=PCM if response_format == "pcm" else wav_bytes(22050))

    client = OpenAICompatibleTTSClient(
        base_url="https://speech.example.test",
        model="test-model",
        voice="test-voice",
        response_format=response_format,
        pcm_sample_rate=22050,
        transport=httpx.MockTransport(respond),
    )
    try:
        assert_preview(await client.test_connection(), 22050)
    finally:
        await client.disconnect()
    assert len(requests) == 1
    assert requests[0]["model"] == "test-model"
    assert requests[0]["voice"] == "test-voice"
    assert requests[0]["response_format"] == response_format
