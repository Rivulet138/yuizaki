from __future__ import annotations

import base64
import re
from io import BytesIO

MAX_OCR_IMAGE_BYTES = 10 * 1024 * 1024
MAX_OCR_IMAGE_SIDE = 8192
MAX_OCR_IMAGE_PIXELS = 16 * 1024 * 1024  # Fits two 4K UHD displays side by side.

_DATA_URL_PREFIX_RE = re.compile(r"^data:[^,]*,", re.IGNORECASE)


class OCRImageTooLargeError(ValueError):
    def __init__(self, estimated_bytes: int) -> None:
        super().__init__("image payload exceeds OCR limit")
        self.estimated_bytes = estimated_bytes


def normalize_base64_image_payload(image_base64: str) -> str:
    return _DATA_URL_PREFIX_RE.sub("", image_base64.strip())


def _decoded_size_estimate(payload: str) -> int:
    padding = int(payload.endswith("=")) + int(payload.endswith("=="))
    return max(0, (len(payload) * 3 // 4) - padding)


def estimate_base64_decoded_bytes(image_base64: str) -> int:
    return _decoded_size_estimate(normalize_base64_image_payload(image_base64))


def decode_base64_image_payload(image_base64: str, *, max_bytes: int = MAX_OCR_IMAGE_BYTES) -> bytes:
    payload = normalize_base64_image_payload(image_base64)
    estimated_bytes = _decoded_size_estimate(payload)
    if estimated_bytes > max_bytes:
        raise OCRImageTooLargeError(estimated_bytes)
    if not payload:
        raise ValueError("image must be valid base64")
    try:
        decoded = base64.b64decode(payload, validate=True)
    except ValueError:
        raise ValueError("image must be valid base64") from None
    if len(decoded) > max_bytes:
        raise OCRImageTooLargeError(len(decoded))
    return decoded


def prepare_ocr_image(image: str | bytes) -> bytes:
    """Check screenshot metadata before letting the engine decode pixels."""
    image_bytes = decode_base64_image_payload(image) if isinstance(image, str) else image
    if len(image_bytes) > MAX_OCR_IMAGE_BYTES:
        raise OCRImageTooLargeError(len(image_bytes))

    # Keep image parsing off the startup path when OCR is unused.
    from PIL import Image, UnidentifiedImageError

    try:
        with BytesIO(image_bytes) as stream, Image.open(stream, formats=["PNG", "JPEG"]) as screenshot:
            width, height = screenshot.size
    except Image.DecompressionBombError:
        raise ValueError("image exceeds OCR dimension limit") from None
    except UnidentifiedImageError:
        raise ValueError("image must be a PNG or JPEG screenshot") from None
    if max(width, height) > MAX_OCR_IMAGE_SIDE or width * height > MAX_OCR_IMAGE_PIXELS:
        raise ValueError("image exceeds OCR dimension limit")
    return image_bytes
