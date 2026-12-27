from __future__ import annotations

from base64 import b64encode
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from modules.ocr import payload
from modules.ocr.recognizer import OCRClient
from PIL import Image
from socket_events import ScreenshotEvents
from socket_handlers.perception import build_ocr_request_handler


def _image_base64(width: int, height: int, *, image_format: str = "PNG") -> str:
    with BytesIO() as buffer, Image.new("L" if image_format == "JPEG" else "1", (width, height)) as image:
        image.save(buffer, format=image_format)
        return b64encode(buffer.getvalue()).decode("ascii")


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


@pytest.mark.asyncio
async def test_socket_decodes_once_and_shares_the_visual_ocr_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    client = OCRClient()
    engine = Mock(return_value=([([[0, 0], [1, 1]], "hello", 0.9)], None))
    monkeypatch.setattr(client, "_create_engine", Mock(return_value=engine))
    decode = Mock(wraps=payload.base64.b64decode)
    monkeypatch.setattr(payload.base64, "b64decode", decode)
    emit = AsyncMock()
    handler = build_ocr_request_handler(
        sio=SimpleNamespace(emit=emit), ocr_client_provider=lambda: client, max_image_bytes=payload.MAX_OCR_IMAGE_BYTES,
    )
    encoded = _image_base64(10, 10)

    assert await handler("sid", {"mode": "ocr", "image": f"data:image/png;base64,{encoded}"})
    decode.assert_called_once_with(encoded, validate=True)
    result = await client.recognize(encoded)

    assert result["text"] == "hello"
    engine.assert_called_once()
    emit.assert_awaited_once_with(ScreenshotEvents.RESULT, result, to="sid")


@pytest.mark.asyncio
@pytest.mark.parametrize(("width", "height"), [(8193, 1), (5000, 4000)])
async def test_oversized_image_dimensions_do_not_initialize_engine(
    monkeypatch: pytest.MonkeyPatch, width: int, height: int,
) -> None:
    client = OCRClient()
    create = Mock(side_effect=AssertionError("oversized input must not initialize the engine"))
    monkeypatch.setattr(client, "_create_engine", create)
    encoded = _image_base64(width, height)

    result = await client.recognize(encoded)

    assert result["status"] == "error"
    assert "OCR dimension limit" in str(result["error"])
    create.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(("width", "height", "image_format"), [(3840, 2160, "JPEG"), (7680, 2160, "PNG")])
async def test_ocr_accepts_single_and_double_4k_dimensions(
    monkeypatch: pytest.MonkeyPatch, width: int, height: int, image_format: str,
) -> None:
    client = OCRClient()
    engine = Mock(return_value=(None, None))
    monkeypatch.setattr(client, "_create_engine", Mock(return_value=engine))

    assert (await client.recognize(_image_base64(width, height, image_format=image_format)))["status"] == "ok"
    engine.assert_called_once()
