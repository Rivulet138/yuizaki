from __future__ import annotations

from socket_server_security import _parse_socket_allowed_origins, _socket_auth_allowed


def test_socket_origins_reject_non_canonical_and_keep_packaged_origin() -> None:
    origins = _parse_socket_allowed_origins('https://example.com,https://example.com/,javascript://bad,https://user@example.com')

    assert origins == ['https://example.com', 'yuizaki-app://renderer']


def test_socket_auth_accepts_loopback_and_requires_token_for_remote_clients() -> None:
    assert _socket_auth_allowed({}, '', {'REMOTE_ADDR': '127.0.0.1'}) is True
    assert _socket_auth_allowed({'authorization': 'Bearer secret'}, 'secret', {'REMOTE_ADDR': '192.0.2.4'}) is True
    assert _socket_auth_allowed({'token': 'wrong'}, 'secret', {'REMOTE_ADDR': '192.0.2.4'}) is False
    assert _socket_auth_allowed({}, '', {'REMOTE_ADDR': '192.0.2.4'}) is False
