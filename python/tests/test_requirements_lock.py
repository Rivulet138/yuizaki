from __future__ import annotations

from scripts.check_requirements_lock import LOCK_MATRIX, ROOT, _parse_requirements


def test_aiofiles_is_not_a_direct_runtime_dependency() -> None:
    manifests = set(LOCK_MATRIX.values())
    for manifest_name in manifests:
        assert "aiofiles" not in _parse_requirements(ROOT / manifest_name)

    for lock_name in LOCK_MATRIX:
        assert "aiofiles" not in _parse_requirements(ROOT / lock_name)
