from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from modules.ocr import payload
from modules.ocr.recognizer import OCRClient
from socket_events import ScreenshotEvents
from socket_handlers.perception import build_ocr_request_handler


@pytest.mark.parametrize("encoded", ["YQ==", "data:image/png;base64,YQ=="])
def test_decode_preserves_raw_and_data_url_inputs(encoded: str) -> None:
    assert payload.decode_base64_image_payload(encoded, max_bytes=1) == b"a"


@pytest.mark.parametrize("encoded", ["", "data:image/png;base64,", "Y Q=="])
def test_decode_rejects_empty_or_malformed_payloads(encoded: str) -> None:
    with pytest.raises(ValueError):
        payload.decode_base64_image_payload(encoded)


@pytest.mark.asyncio
async def test_socket_rejects_oversize_before_allocating_decoded_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    decode = Mock(side_effect=AssertionError("large payload must not be decoded"))
    monkeypatch.setattr(payload.base64, "b64decode", decode)
    emit = AsyncMock()
    client = Mock()
    handler = build_ocr_request_handler(sio=SimpleNamespace(emit=emit), ocr_client_provider=client, max_image_bytes=1)

    assert await handler("sid", {"mode": "ocr", "frame_id": "frame", "image": "YWI="})

    decode.assert_not_called()
    client.assert_not_called()
    emit.assert_awaited_once_with(ScreenshotEvents.RESULT, {
        "frame_id": "frame",
        "error": "IMAGE_TOO_LARGE",
        "message": "image payload exceeds OCR limit",
        "max_bytes": 1,
        "estimated_bytes": 2,
    }, to="sid")


@pytest.mark.asyncio
async def test_invalid_input_does_not_initialize_ocr_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    client = OCRClient()
    create = Mock(side_effect=AssertionError("bad input must not initialize the engine"))
    monkeypatch.setattr(client, "_create_engine", create)

    result = await client.recognize("not-base64!")

    assert result == {"status": "error", "error": "image must be valid base64", "text": "", "blocks": []}
    assert client.initialization_state == "idle"
    create.assert_not_called()
