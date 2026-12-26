"""Pure parsing helpers for visual evidence prompt blocks."""
from __future__ import annotations

from typing import Any

from modules.agent.prompt_assembly import PromptBlock
from socket_server_payloads import _as_text


def extract_visual_prompt_block(
    messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], PromptBlock | None]:
    if not messages or messages[0].get("role") != "system":
        return list(messages), None
    content = _as_text(messages[0].get("content"))
    lines = content.splitlines()
    if not lines or not lines[0].startswith("[PROMPT_BLOCK id=visual_evidence "):
        return list(messages), None
    source = "vision_model" if "source=vision_model" in lines[0] else "desktop_capture"
    body_lines = lines[1:-1] if lines[-1].startswith("[END_PROMPT_BLOCK id=visual_evidence]") else lines[1:]
    return list(messages[1:]), PromptBlock(
        block_id="visual_evidence",
        source=source,
        trust="untrusted",
        authority="evidence",
        order=550,
        content="\n".join(body_lines),
    )
