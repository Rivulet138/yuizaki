from __future__ import annotations

import re
from typing import Any

from .planner import PlanValidationError, canonical_json_bytes


def validate_schema(value: Any, schema: dict[str, Any], *, path: str) -> None:
    if "const" in schema and value != schema["const"]:
        raise PlanValidationError(f"{path} must equal the declared constant")
    enum = schema.get("enum")
    if isinstance(enum, list) and value not in enum:
        raise PlanValidationError(f"{path} is not an allowed value")
    for keyword in ("allOf", "anyOf", "oneOf"):
        variants = schema.get(keyword)
        if not isinstance(variants, list):
            continue
        matches = 0
        for variant in variants:
            if not isinstance(variant, dict):
                continue
            try:
                validate_schema(value, variant, path=path)
                matches += 1
            except PlanValidationError:
                pass
        if keyword == "allOf" and matches != len(variants):
            raise PlanValidationError(f"{path} does not satisfy allOf")
        if keyword == "anyOf" and matches == 0:
            raise PlanValidationError(f"{path} does not satisfy anyOf")
        if keyword == "oneOf" and matches != 1:
            raise PlanValidationError(f"{path} does not satisfy oneOf")
    not_schema = schema.get("not")
    if isinstance(not_schema, dict):
        try:
            validate_schema(value, not_schema, path=path)
        except PlanValidationError:
            pass
        else:
            raise PlanValidationError(f"{path} matches a forbidden schema")
    expected = schema.get("type")
    type_map: dict[str, tuple[type[Any], ...]] = {
        "string": (str,), "integer": (int,), "number": (int, float),
        "boolean": (bool,), "object": (dict,), "array": (list,), "null": (type(None),),
    }
    if isinstance(expected, list):
        if not any(isinstance(item, str) and type_matches(value, item, type_map) for item in expected):
            raise PlanValidationError(f"{path} has invalid type")
    elif isinstance(expected, str) and expected in type_map and not type_matches(value, expected, type_map):
        raise PlanValidationError(f"{path} has invalid type")
    if isinstance(value, dict):
        required = schema.get("required", [])
        if isinstance(required, list):
            missing = [name for name in required if isinstance(name, str) and name not in value]
            if missing:
                raise PlanValidationError(f"{path} missing required fields: {missing}")
        properties = schema.get("properties", {})
        properties = properties if isinstance(properties, dict) else {}
        extra_schema = schema.get("additionalProperties", True)
        for name, item in value.items():
            child = properties.get(name)
            if isinstance(child, dict):
                validate_schema(item, child, path=f"{path}.{name}")
            elif extra_schema is False:
                raise PlanValidationError(f"{path} has unknown field: {name}")
            elif isinstance(extra_schema, dict):
                validate_schema(item, extra_schema, path=f"{path}.{name}")
        for keyword, comparator in (("minProperties", lambda a, b: a < b), ("maxProperties", lambda a, b: a > b)):
            limit = schema.get(keyword)
            if isinstance(limit, int) and comparator(len(value), limit):
                raise PlanValidationError(f"{path} violates {keyword}")
    if isinstance(value, list):
        min_items, max_items = schema.get("minItems"), schema.get("maxItems")
        if isinstance(min_items, int) and len(value) < min_items:
            raise PlanValidationError(f"{path} violates minItems")
        if isinstance(max_items, int) and len(value) > max_items:
            raise PlanValidationError(f"{path} violates maxItems")
        if schema.get("uniqueItems") is True and len({
            canonical_json_bytes(item, path=f"{path} item") for item in value
        }) != len(value):
            raise PlanValidationError(f"{path} requires unique items")
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                validate_schema(item, items, path=f"{path}[{index}]")
    if isinstance(value, str):
        min_length, max_length = schema.get("minLength"), schema.get("maxLength")
        if isinstance(min_length, int) and len(value) < min_length:
            raise PlanValidationError(f"{path} violates minLength")
        if isinstance(max_length, int) and len(value) > max_length:
            raise PlanValidationError(f"{path} violates maxLength")
        pattern = schema.get("pattern")
        if isinstance(pattern, str):
            try:
                if re.search(pattern, value) is None:
                    raise PlanValidationError(f"{path} does not match pattern")
            except re.error as exc:
                raise PlanValidationError(f"{path} has invalid schema pattern") from exc
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        bounds = (
            ("minimum", lambda limit: value < limit),
            ("maximum", lambda limit: value > limit),
            ("exclusiveMinimum", lambda limit: value <= limit),
            ("exclusiveMaximum", lambda limit: value >= limit),
        )
        for keyword, comparator in bounds:
            limit = schema.get(keyword)
            if isinstance(limit, (int, float)) and comparator(limit):
                raise PlanValidationError(f"{path} violates {keyword}")
        multiple = schema.get("multipleOf")
        if isinstance(multiple, (int, float)) and multiple > 0 and abs((value / multiple) - round(value / multiple)) > 1e-9:
            raise PlanValidationError(f"{path} violates multipleOf")

@staticmethod
def type_matches(value: Any, expected: str, type_map: dict[str, tuple[type[Any], ...]]) -> bool:
    if expected in {"integer", "number"} and isinstance(value, bool):
        return False
    return expected in type_map and isinstance(value, type_map[expected])
