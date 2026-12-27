import json

import pytest
from modules.pet_control.parser import (
    _normalize_parameter_overrides,
    build_pet_control_response_format,
    extract_pet_control_payload,
    filter_pet_control_payload,
)


def test_invalid_motion_pair_is_removed_without_substitution() -> None:
    context = {
        "emotions": ["happy"],
        "motionGroups": ["Tap", "Wave"],
        "motionOptions": [
            {"group": "Tap", "index": 0},
            {"group": "Wave", "index": 3},
        ],
    }

    filtered = filter_pet_control_payload(
        {"emotion_id": "happy", "motion_group": "Tap", "motion_index": 3},
        context,
    )

    assert filtered is not None
    assert "motion_group" not in filtered
    assert "motion_index" not in filtered


def test_sentence_invalid_motion_pair_is_removed_without_substitution() -> None:
    context = {
        "emotions": ["happy"],
        "motionGroups": ["Tap", "Wave"],
        "motionOptions": [
            {"group": "Tap", "index": 0},
            {"group": "Wave", "index": 3},
        ],
    }

    filtered = filter_pet_control_payload(
        {
            "emotion_id": "happy",
            "motion_group": "Tap",
            "motion_index": 0,
            "sentence_emotions": [
                {"sentence_index": 0, "motion_group": "Tap", "motion_index": 3}
            ],
        },
        context,
    )

    assert filtered is not None
    assert "sentence_emotions" not in filtered


def test_parameter_bounds_accept_manifest_camel_case_context() -> None:
    filtered = filter_pet_control_payload(
        {
            "emotion_id": "happy",
            "parameter_overrides": [{"id": "ParamA", "value": 8}],
        },
        {
            "emotions": ["happy"],
            "parameterControls": [{"id": "ParamA", "min": -1, "max": 1}],
        },
    )

    assert filtered is not None
    assert filtered["parameter_overrides"][0]["value"] == 1


def test_non_finite_parameter_values_are_dropped() -> None:
    assert _normalize_parameter_overrides([
        {"id": "nan", "value": float("nan")},
        {"id": "infinity", "value": float("inf")},
    ]) == []


@pytest.mark.parametrize("payload, expected", [
    ({}, None),
    ({"intensity": 0.4}, {"intensity": 0.4}),
    ({"duration_ms": 900}, {"duration_ms": 900}),
    ({"expression_name": "smile"}, {"expression_name": "smile"}),
    ({"emotion_id": "happy"}, {"emotion_id": "happy"}),
    ({"motion_group": "Tap", "motion_index": 2}, {"motion_group": "Tap", "motion_index": 2}),
    ({"motion_group": "Tap"}, None),
    ({"emotion_id": "unknown", "motion_group": "unknown", "motion_index": 0}, None),
])
def test_filter_does_not_invent_default_actions_or_scalar_hints(payload, expected) -> None:
    context = {
        "emotions": ["happy"],
        "motionGroups": ["Tap"],
        "motionOptions": [{"group": "Tap", "index": 2}],
        "expressions": ["smile"],
    }
    assert filter_pet_control_payload(payload, context) == expected


def test_motion_schema_keeps_model_groups_for_top_level_and_sentence_cues() -> None:
    response_format = build_pet_control_response_format({
        "motionGroups": ["Idle"],
        "motionOptions": [{"group": "Tap", "index": 2}],
    })
    assert response_format["json_schema"]["strict"] is True
    schema = response_format["json_schema"]["schema"]
    properties = schema["properties"]["pet_control"]["anyOf"][0]["properties"]
    cue_properties = properties["sentence_emotions"]["items"]["properties"]
    for action_properties in (properties, cue_properties):
        assert action_properties["motion_group"] == {
            "type": ["string", "null"], "enum": ["Idle", "Tap", None],
        }
        assert action_properties["motion_index"] == {"type": ["integer", "null"]}


def test_extract_fenced_reply_preserves_only_explicit_control() -> None:
    payload = {"reply": " Hello ", "pet_control": {"expression_name": "smile"}}
    assert extract_pet_control_payload("```json\n" + json.dumps(payload) + "\n```") == (
        "Hello", {"expression_name": "smile"},
    )
    assert extract_pet_control_payload("  plain reply  ") == ("plain reply", None)
    assert extract_pet_control_payload('{"reply": invalid}') == ('{"reply": invalid}', None)
