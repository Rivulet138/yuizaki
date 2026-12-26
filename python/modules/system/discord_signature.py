from __future__ import annotations

import hashlib

_ED25519_Q = 2**255 - 19

_ED25519_L = 2**252 + 27742317777372353535851937790883648493

_ED25519_D = (-121665 * pow(121666, _ED25519_Q - 2, _ED25519_Q)) % _ED25519_Q

_ED25519_I = pow(2, (_ED25519_Q - 1) // 4, _ED25519_Q)


def _ed25519_xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_ED25519_D * y * y + 1, _ED25519_Q - 2, _ED25519_Q) % _ED25519_Q
    x = pow(xx, (_ED25519_Q + 3) // 8, _ED25519_Q)
    if (x * x - xx) % _ED25519_Q != 0:
        x = x * _ED25519_I % _ED25519_Q
    return x

def _ed25519_decode_point(value: bytes) -> tuple[int, int] | None:
    if len(value) != 32:
        return None
    encoded = int.from_bytes(value, "little")
    sign = encoded >> 255
    y = encoded & ((1 << 255) - 1)
    if y >= _ED25519_Q:
        return None
    x = _ed25519_xrecover(y)
    if (x * x - (y * y - 1) * pow(_ED25519_D * y * y + 1, _ED25519_Q - 2, _ED25519_Q)) % _ED25519_Q != 0:
        return None
    if (x & 1) != sign:
        x = _ED25519_Q - x
    if x == 0 and sign:
        return None
    return x, y

def _ed25519_add(left: tuple[int, int], right: tuple[int, int]) -> tuple[int, int]:
    x1, y1 = left
    x2, y2 = right
    product = _ED25519_D * x1 * x2 * y1 * y2 % _ED25519_Q
    denominator_x = pow(1 + product, _ED25519_Q - 2, _ED25519_Q)
    denominator_y = pow(1 - product, _ED25519_Q - 2, _ED25519_Q)
    return (
        (x1 * y2 + x2 * y1) * denominator_x % _ED25519_Q,
        (y1 * y2 + x1 * x2) * denominator_y % _ED25519_Q,
    )

def _ed25519_scalarmult(point: tuple[int, int], scalar: int) -> tuple[int, int]:
    result = (0, 1)
    current = point
    while scalar:
        if scalar & 1:
            result = _ed25519_add(result, current)
        current = _ed25519_add(current, current)
        scalar >>= 1
    return result

_ED25519_BASE = _ed25519_decode_point(bytes.fromhex("5866666666666666666666666666666666666666666666666666666666666666"))

def verify_discord_signature(*, body: bytes, timestamp: str, signature: str, public_key: str) -> bool:
    """Verify Discord's ``timestamp + raw_body`` Ed25519 signature."""

    try:
        signature_bytes = bytes.fromhex(signature)
        public_key_bytes = bytes.fromhex(public_key)
    except ValueError:
        return False
    if len(signature_bytes) != 64 or len(public_key_bytes) != 32 or _ED25519_BASE is None:
        return False
    r_point = _ed25519_decode_point(signature_bytes[:32])
    a_point = _ed25519_decode_point(public_key_bytes)
    scalar = int.from_bytes(signature_bytes[32:], "little")
    if r_point is None or a_point is None or scalar >= _ED25519_L:
        return False
    identity = (0, 1)
    if (
        _ed25519_scalarmult(r_point, 8) == identity
        or _ed25519_scalarmult(a_point, 8) == identity
        or _ed25519_scalarmult(r_point, _ED25519_L) != identity
        or _ed25519_scalarmult(a_point, _ED25519_L) != identity
    ):
        return False
    # The public key is part of the challenge; keep the construction explicit
    # so raw-body verification cannot accidentally hash a re-encoded payload.
    digest = hashlib.sha512(signature_bytes[:32] + public_key_bytes + timestamp.encode("utf-8") + body).digest()
    challenge = int.from_bytes(digest, "little") % _ED25519_L
    return _ed25519_scalarmult(_ED25519_BASE, scalar) == _ed25519_add(r_point, _ed25519_scalarmult(a_point, challenge))

