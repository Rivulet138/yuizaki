from __future__ import annotations

import hashlib
import logging
import re
from collections.abc import Callable
from typing import Any

_MAX_WORLD_BOOK_REGEX_LENGTH = 200
_MAX_WORLD_BOOK_REGEX_HAYSTACK = 20_000
_WORLD_BOOK_REGEX_TIMEOUT_SECONDS = 0.05
_UNSAFE_NESTED_QUANTIFIER = re.compile(
    r"\((?:[^()\\]|\.)*[+*](?:[^()\\]|\.)*\)[+*{]"  # (a+)+ or (a*)*
    r"|\[[^\]]*[+*][^\]]*\][+*{]"  # [a+]+
)


def safe_world_book_regex(pattern: str, *, safe_regex_engine: Any) -> bool:
    """Bound user-supplied regexes so one world-book entry cannot stall a turn."""
    if len(pattern) > _MAX_WORLD_BOOK_REGEX_LENGTH:
        return False
    if re.search(r"\\[1-9]", pattern):
        return False
    if _UNSAFE_NESTED_QUANTIFIER.search(pattern) is not None:
        return False
    if safe_regex_engine is None:
        return False
    return True


def entry_key_matches(
    haystack: str,
    key: str,
    *,
    case_sensitive: bool,
    whole_words: bool,
    safe_regex_engine: Any,
    logger: logging.Logger,
) -> bool:
    needle = key.strip()
    if not needle:
        return False
    regex_match = re.fullmatch(r"/(.*)/([A-Za-z]*)", needle, re.DOTALL)
    if regex_match:
        pattern, flag_text = regex_match.groups()
        if not safe_world_book_regex(pattern, safe_regex_engine=safe_regex_engine):
            return False
        flags = 0
        if "i" in flag_text or not case_sensitive:
            flags |= re.IGNORECASE
        if "m" in flag_text:
            flags |= re.MULTILINE
        if "s" in flag_text:
            flags |= re.DOTALL
        bounded_haystack = haystack[:_MAX_WORLD_BOOK_REGEX_HAYSTACK]
        if safe_regex_engine is None:
            return False
        try:
            return safe_regex_engine.search(
                pattern,
                bounded_haystack,
                flags,
                timeout=_WORLD_BOOK_REGEX_TIMEOUT_SECONDS,
            ) is not None
        except TimeoutError:
            return False
        except safe_regex_engine.error:
            return False
        except (TypeError, ValueError):
            logger.warning("World-book regex engine rejected a bounded search; entry skipped")
            return False
    text = haystack if case_sensitive else haystack.lower()
    needle = needle if case_sensitive else needle.lower()
    if not whole_words:
        return needle in text
    pattern = rf"(?<![A-Za-z0-9_]){re.escape(needle)}(?![A-Za-z0-9_])"
    return re.search(pattern, text) is not None


def entry_probability_allows(
    entry: dict[str, Any],
    haystack: str,
    *,
    as_float: Callable[[Any, float, float, float], float],
) -> bool:
    probability = as_float(entry.get("probability"), 100.0, 0.0, 100.0)
    if probability >= 100:
        return True
    if probability <= 0:
        return False
    seed = f"{entry.get('title') or ''}\n{entry.get('content') or ''}\n{haystack}".encode("utf-8", "ignore")
    digest = hashlib.sha256(seed).digest()
    roll = int.from_bytes(digest[:4], "big") / 0xFFFFFFFF * 100
    return roll <= probability


def bounded_keys(
    entry: dict[str, Any],
    field: str,
    *,
    as_list: Callable[[Any], list[Any]],
    max_keys: int,
    logger: logging.Logger,
) -> list[str]:
    keys = [str(item).strip() for item in as_list(entry.get(field)) if str(item).strip()]
    if len(keys) > max_keys:
        logger.warning(
            "World-book entry '%s' declares %d %s keys; only the first %d are scanned",
            entry.get("title") or entry.get("id") or "?",
            len(keys),
            field,
            max_keys,
        )
        return keys[:max_keys]
    return keys


def entry_matches(
    entry: dict[str, Any],
    haystack: str,
    *,
    entry_key_matches: Callable[..., bool],
    entry_probability_allows: Callable[[dict[str, Any], str], bool],
    bounded_keys: Callable[[dict[str, Any], str], list[str]],
) -> bool:
    if entry.get("constant") is True:
        return entry_probability_allows(entry, haystack)
    case_sensitive = entry.get("caseSensitive") is True
    whole_words = entry.get("matchWholeWords") is True
    keys = bounded_keys(entry, "keys")
    if not keys:
        return entry_probability_allows(entry, haystack)
    primary_match = any(
        entry_key_matches(haystack, key, case_sensitive=case_sensitive, whole_words=whole_words)
        for key in keys
    )
    if not primary_match:
        return False
    secondary_keys = bounded_keys(entry, "secondaryKeys")
    if entry.get("selective") is True and secondary_keys:
        secondary_match = any(
            entry_key_matches(haystack, key, case_sensitive=case_sensitive, whole_words=whole_words)
            for key in secondary_keys
        )
        if not secondary_match:
            return False
    return entry_probability_allows(entry, haystack)


def build_world_book_prompt(
    profile: dict[str, Any] | None,
    messages: list[dict[str, Any]],
    *,
    as_dict: Callable[[Any], dict[str, Any]],
    as_list: Callable[[Any], list[Any]],
    as_int: Callable[[Any, int, int, int], int],
    clean_text: Callable[..., str],
    message_to_text: Callable[[Any], str],
    entry_matches: Callable[[dict[str, Any], str], bool],
    context_data_block: Callable[..., str],
    max_entries: int,
    logger: logging.Logger,
) -> str:
    world_book = as_dict(as_dict(profile).get("worldBook"))
    if world_book.get("enabled") is not True:
        return ""

    scan_depth = as_int(world_book.get("scanDepth"), 8, 1, 32)
    entry_limit = as_int(world_book.get("maxEntries"), 8, 1, 64)
    budget_tokens = as_int(world_book.get("budgetTokens"), 1200, 128, 32000)
    recent_text = "\n".join(message_to_text(message.get("content")) for message in messages[-scan_depth:])
    entries: list[dict[str, Any]] = []
    scanned_entries = 0
    for raw_entry in as_list(world_book.get("entries")):
        if scanned_entries >= max_entries:
            logger.warning(
                "World book declares more than %d entries; the remainder is ignored",
                max_entries,
            )
            break
        entry = as_dict(raw_entry)
        content = clean_text(entry.get("content"))
        if entry.get("enabled") is False or not content:
            continue
        scanned_entries += 1
        if entry_matches(entry, recent_text):
            entries.append(entry)

    if not entries:
        return ""

    def priority(entry: dict[str, Any]) -> tuple[int, int, str]:
        try:
            insertion_priority = int(entry.get("priority") or 0)
        except (TypeError, ValueError):
            insertion_priority = 0
        try:
            insertion_order = int(entry.get("insertionOrder") or 0)
        except (TypeError, ValueError):
            insertion_order = 0
        return (insertion_order, -insertion_priority, str(entry.get("title") or ""))

    lines: list[str] = []
    budget_chars = max(512, budget_tokens * 4)
    used_chars = 0
    for entry in sorted(entries, key=priority)[:entry_limit]:
        title = clean_text(entry.get("title"), 160) or "未命名条目"
        content = clean_text(entry.get("content"))
        block = f"[{title}]\n{content}"
        next_size = len(block) + (2 if lines else 0)
        if lines and used_chars + next_size > budget_chars:
            continue
        if not lines and next_size > budget_chars:
            block = block[:budget_chars].rstrip()
            next_size = len(block)
        lines.append(block)
        used_chars += next_size

    return context_data_block(
        "world_book",
        "\n\n".join(lines),
        guidance="把条目视为可能过期的背景设定；与本轮事实冲突时以当前用户和工具证据为准。",
    )
