from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, call

import pytest

from modules.core.state import GenerationManager
from modules.tts.companion_voice import CompanionVoiceOverride
from modules.tts.synthesizer import TTSClient
from socket_server_tts import run_streaming_tts, schedule_tts_for_generation


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["normal", "stream_wav", "stream_pcm"])
async def test_companion_reference_reaches_inference_then_falls_back(tmp_path, transport):
    global_audio = tmp_path / "global.wav"
    custom_audio = tmp_path / "companion.wav"
    global_audio.touch()
    custom_audio.touch()
    client = TTSClient(
        language="ja", ref_audio=str(global_audio), ref_text="global", audio_cache_dir=tmp_path,
    )
    client._available = True
    reference = (str(global_audio), "global", "Japanese")
    calls = []

    def set_reference(character, path, text, *, language):
        nonlocal reference
        reference = (path, text, language)

    def wav(*, save_path, **kwargs):
        calls.append((reference, kwargs["language"]))
        Path(save_path).write_bytes(b"audio")

    async def pcm(**kwargs):
        calls.append((reference, kwargs["language"]))
        yield b"\x00\x00"

    client._genie = SimpleNamespace(set_reference_audio=set_reference, tts=wav)
    if transport == "stream_pcm":
        client._genie.tts_async = pcm
    adapter = SimpleNamespace(send_json=AsyncMock())
    generation = SimpleNamespace(
        full_text="Hello!", session_id="session", generation_id="generation",
        invalidated=False, cancel=asyncio.Event(),
    )
    voice = CompanionVoiceOverride(ref_audio=str(custom_audio), ref_text="companion", lang="en")
    for override in (voice, None):
        if transport == "normal":
            await client.synthesize(adapter, generation, voice=override)
        else:
            assert await client.synthesize_stream_segment(adapter, generation, "Hello!", 0, voice=override)
        assert reference == (str(global_audio), "global", "Japanese")
    assert calls == [
        ((str(custom_audio), "companion", "English"), "English"),
        ((str(global_audio), "global", "Japanese"), "Japanese"),
    ]
    expected_type = "tts_pcm" if transport == "stream_pcm" else "tts_audio"
    assert [event.args[0]["type"] for event in adapter.send_json.await_args_list] == [expected_type, expected_type]
    assert client.status_snapshot()["configured_language"] == "ja"


@pytest.mark.asyncio
@pytest.mark.parametrize("transport", ["normal", "stream_wav", "stream_pcm"])
async def test_language_only_override_does_not_mutate_loaded_genie_character(tmp_path, transport):
    client = TTSClient(language="ja", audio_cache_dir=tmp_path)
    client._available = True
    model = SimpleNamespace(LANGUAGE="Japanese")
    languages = []

    def wav(*, character_name, text, play, split_sentence, save_path):
        languages.append(model.LANGUAGE)
        Path(save_path).write_bytes(b"audio")

    async def pcm(*, character_name, text, play, split_sentence, save_path):
        languages.append(model.LANGUAGE)
        yield b"\x00\x00"

    client._genie = SimpleNamespace(
        Internal=SimpleNamespace(model_manager={client._character: model}),
        tts=wav,
        set_reference_audio=Mock(),
    )
    if transport == "stream_pcm":
        client._genie.tts_async = pcm
    adapter = SimpleNamespace(send_json=AsyncMock())
    generation = SimpleNamespace(
        full_text="Hello!", session_id="session", generation_id="generation",
        invalidated=False, cancel=asyncio.Event(),
    )
    for voice in (CompanionVoiceOverride(lang="en"), None):
        if transport == "normal":
            await client.synthesize(adapter, generation, voice=voice)
        else:
            assert await client.synthesize_stream_segment(adapter, generation, "Hello!", 0, voice=voice)
        assert model.LANGUAGE == "Japanese"

    assert languages == ["Japanese", "Japanese"]
    client._genie.set_reference_audio.assert_not_called()
    client._genie.set_reference_audio.assert_not_called()


@pytest.mark.asyncio
async def test_interrupted_pcm_restores_global_reference(tmp_path):
    client = TTSClient(ref_audio=str(tmp_path / "global.wav"), ref_text="global", audio_cache_dir=tmp_path)
    client._available = True
    started = asyncio.Event()

    async def pcm(**kwargs):
        started.set()
        await asyncio.Event().wait()
        yield b"\x00\x00"

    genie = SimpleNamespace(set_reference_audio=Mock(), tts_async=pcm, stop=Mock())
    client._genie = genie
    generation = SimpleNamespace(
        session_id="session", generation_id="generation", invalidated=False, cancel=asyncio.Event(),
    )
    task = asyncio.create_task(client.synthesize_stream_segment(
        SimpleNamespace(send_json=AsyncMock()), generation, "Hello!", 0,
        voice=CompanionVoiceOverride(ref_text="companion"),
    ))
    await asyncio.wait_for(started.wait(), timeout=2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, timeout=2)
    assert [entry.args[2] for entry in genie.set_reference_audio.call_args_list] == ["companion", "global"]
    genie.stop.assert_called_once()


@pytest.mark.asyncio
@pytest.mark.parametrize("streaming", [False, True])
async def test_socket_tts_resolves_workspace_voice_for_each_turn(monkeypatch, streaming):
    client = SimpleNamespace(
        status_snapshot=Mock(return_value={"configured_language": "ja"}),
        synthesize=AsyncMock(), synthesize_stream_segment=AsyncMock(return_value=True),
        complete_stream=AsyncMock(),
    )
    repo = SimpleNamespace(get_workspace_companion=Mock(side_effect=[
        {"voice_profile": {"lang": "en", "ref_text": "custom", "base_url": "ignored"}},
        {"voice_profile": None},
        {"voice_profile": {"lang": "auto"}},
        {"voice_profile": None},
    ]))
    server = SimpleNamespace(
        tts_client=client, llm_client=object(), generation_mgr=GenerationManager(),
        runtime_context=SimpleNamespace(db_repo=repo),
        _generation_is_current=lambda gen: True, _forward_tts_message=AsyncMock(),
    )
    translate = AsyncMock(return_value="spoken")
    monkeypatch.setattr("socket_server_tts._translate_tts_text", translate)
    for turn in ("custom", "default", "auto", "global-auto"):
        if turn == "global-auto":
            client.status_snapshot.return_value = {"configured_language": "auto"}
        generation = server.generation_mgr.start(turn)
        generation.tokens.append("Hello!")
        if streaming:
            queue = asyncio.Queue()
            for text in ("Hello!", "Again!", None):
                queue.put_nowait(text)
            await run_streaming_tts(
                server, queue, client, target_sid="sid", generation_session_id=turn,
                generation=generation, workspace_id="workspace", model=None, translate_text=translate,
            )
        else:
            await schedule_tts_for_generation(server, turn, "sid", workspace_id="workspace")
            await generation.tts_task
    expected = [CompanionVoiceOverride(lang="en", ref_text="custom"), None, CompanionVoiceOverride(lang="auto"), None]
    synthesis = client.synthesize_stream_segment if streaming else client.synthesize
    count = 2 if streaming else 1
    assert [call.kwargs["voice"] for call in synthesis.await_args_list] == [
        voice for voice in expected for _ in range(count)
    ]
    assert [call.kwargs["target_language"] for call in translate.await_args_list] == (
        ["English"] * count + ["Japanese"] * count
    )
    if streaming:
        assert [entry.args[2] for entry in synthesis.await_args_list[-2:]] == ["Hello!", "Again!"]
    else:
        assert synthesis.await_args.args[1].full_text == "Hello!"
    assert repo.get_workspace_companion.call_args_list == [call("workspace")] * 4
