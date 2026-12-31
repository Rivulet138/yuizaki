from pathlib import Path

import httpx
import pytest
from modules.svc.converter import SVCClient


@pytest.mark.parametrize('token', ['', 'local-test-token'])
def test_svc_conversion_passes_configured_token(monkeypatch, tmp_path: Path, token: str) -> None:
    monkeypatch.setenv('SOULX_AUTH_TOKEN', token)
    received = []

    def handle(request: httpx.Request) -> httpx.Response:
        received.append(request.headers.get('authorization'))
        return httpx.Response(200, content=b'wave', headers={'content-type': 'audio/wav'})

    real_client = httpx.Client
    monkeypatch.setattr(httpx, 'Client', lambda **kwargs: real_client(transport=httpx.MockTransport(handle), **kwargs))
    source = tmp_path / 'input.wav'
    target = tmp_path / 'output.wav'
    source.write_bytes(b'audio')
    client = SVCClient(base_url='http://127.0.0.1:7861')

    result = client._convert_with_service(source, target, 'test', 0, 0)

    assert received == [f'Bearer {token}' if token else None]
    assert result['status'] == 'done'
    assert target.read_bytes() == b'wave'
