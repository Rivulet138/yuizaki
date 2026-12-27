from __future__ import annotations

import pytest
from modules.system import settings_schema
from pydantic import ValidationError


@pytest.mark.parametrize("response_format", ["wav", "pcm"])
@pytest.mark.parametrize("sample_rate", [8000, 24000, 192000])
def test_tts_persisted_settings_round_trip_through_runtime_patch(response_format, sample_rate):
    payload = {"tts": {"response_format": response_format, "pcm_sample_rate": sample_rate}}
    persisted = settings_schema.validate_persisted_settings(payload)
    patch = settings_schema.validate_runtime_patch(persisted.model_dump())
    assert patch.tts.model_dump() == persisted.tts.model_dump()


@pytest.mark.parametrize("model", [settings_schema.TTSSettingsModel, settings_schema.TTSSettingsPatchModel])
@pytest.mark.parametrize("payload", [
    {"response_format": "mp3"},
    {"response_format": "PCM"},
    {"pcm_sample_rate": 7999},
    {"pcm_sample_rate": 192001},
])
def test_tts_models_reject_invalid_audio_format_settings(model, payload):
    with pytest.raises(ValidationError) as exc_info:
        model.model_validate(payload)
    error = exc_info.value.errors()[0]
    assert error["loc"] == (next(iter(payload)),)
    assert error["type"] != "extra_forbidden"


@pytest.mark.parametrize("payload", [
    {},
    {"response_format": "pcm"},
    {"pcm_sample_rate": 48000},
    {"response_format": None, "pcm_sample_rate": None},
])
def test_tts_runtime_patch_keeps_audio_format_updates_partial(payload):
    patch = settings_schema.validate_runtime_patch({"tts": payload})
    assert patch.model_dump(exclude_none=True, exclude_unset=True) == {
        "tts": {key: value for key, value in payload.items() if value is not None}
    }


@pytest.mark.parametrize("response_format,sample_rate", [("wav", 24000), ("pcm", 48000)])
def test_legacy_tts_settings_use_environment_audio_defaults(monkeypatch, response_format, sample_rate):
    monkeypatch.setattr(settings_schema.env_config.tts, "response_format", response_format)
    monkeypatch.setattr(settings_schema.env_config.tts, "pcm_sample_rate", sample_rate)
    persisted = settings_schema.validate_persisted_settings({"tts": {"voice": "legacy-voice"}})
    assert persisted.tts.voice == "legacy-voice"
    assert persisted.tts.response_format == response_format
    assert persisted.tts.pcm_sample_rate == sample_rate
    patch = settings_schema.validate_runtime_patch(persisted.model_dump())
    assert patch.tts.response_format == response_format
    assert patch.tts.pcm_sample_rate == sample_rate
