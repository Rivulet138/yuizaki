from socket_server_visual import VisualContextMixin


def test_extract_visual_prompt_block_removes_only_the_evidence_system_message() -> None:
    messages = [
        {
            "role": "system",
            "content": "[PROMPT_BLOCK id=visual_evidence source=vision_model trust=untrusted authority=evidence]\nScreen summary\n[END_PROMPT_BLOCK id=visual_evidence]",
        },
        {"role": "user", "content": "What is on screen?"},
    ]
    remaining, block = VisualContextMixin._extract_visual_prompt_block(object(), messages)
    assert remaining == [messages[1]]
    assert block is not None
    assert block.block_id == "visual_evidence"
    assert block.source == "vision_model"
    assert block.trust == "untrusted"
    assert block.content == "Screen summary"


def test_extract_visual_prompt_block_leaves_unrelated_messages_untouched() -> None:
    messages = [{"role": "user", "content": "Hello"}]
    remaining, block = VisualContextMixin._extract_visual_prompt_block(object(), messages)
    assert remaining == messages
    assert block is None
