from __future__ import annotations

import asyncio

from socket_server_tts import GenerationTTSMessageAdapter, TranslatedGeneration


class _Generation:
    envelope_version = 2
    generation_id = "gen-1"
    turn_id = "turn-1"
    request_id = "req-1"
    interruption_epoch = 4
    session_id = "session-1"
    model = "model-1"
    full_text = "original"


def test_tts_message_adapter_stamps_generation_identity_and_forwards() -> None:
    forwarded: list[tuple[str, str, dict[str, object]]] = []

    async def forward(target_sid: str, session_id: str, msg: dict[str, object]) -> None:
        forwarded.append((target_sid, session_id, dict(msg)))

    async def run() -> None:
        await GenerationTTSMessageAdapter(
            generation=_Generation(),
            generation_session_id="generation-session",
            target_sid="sid-1",
            is_generation_current=lambda _generation: True,
            forward_message=forward,
        ).send_json({"type": "tts_audio", "request_id": "explicit"})

    asyncio.run(run())
    assert forwarded == [(
        "sid-1",
        "generation-session",
        {
            "type": "tts_audio",
            "request_id": "explicit",
            "version": 2,
            "generation_id": "gen-1",
            "turn_id": "turn-1",
            "interruption_epoch": 4,
        },
    )]


def test_tts_message_adapter_drops_stale_generation() -> None:
    forwarded: list[dict[str, object]] = []

    async def forward(_target_sid: str, _session_id: str, msg: dict[str, object]) -> None:
        forwarded.append(msg)

    async def run() -> None:
        await GenerationTTSMessageAdapter(
            generation=_Generation(),
            generation_session_id="generation-session",
            target_sid="sid-1",
            is_generation_current=lambda _generation: False,
            forward_message=forward,
        ).send_json({"type": "tts_audio"})

    asyncio.run(run())
    assert forwarded == []


def test_translated_generation_reuses_source_metadata() -> None:
    translated = TranslatedGeneration(_Generation(), "translated")

    assert translated.full_text == "translated"
    assert translated.session_id == "session-1"
    assert translated.model == "model-1"
