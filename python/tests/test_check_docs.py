from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import check_docs


@pytest.mark.parametrize("target", [
    "#existing-heading", "https://example.com/page", "http://example.com",
    "mailto:person@example.com", "data:image/png;base64,abc", "app://settings",
])
def test_non_file_targets_are_ignored(tmp_path, target) -> None:
    assert check_docs.local_link_target(tmp_path / "README.md", target) is None


@pytest.mark.parametrize("target", [
    "source.py", "source.py#L12", '<source.py> "Source title"',
    "source%20file.py#L12",
])
def test_relative_links_preserve_path_and_fragment_handling(tmp_path, target) -> None:
    expected = "source file.py" if "%20" in target else "source.py"
    assert check_docs.local_link_target(tmp_path / "README.md", target) == tmp_path / expected


def test_checker_keeps_missing_files_fragments_and_policy_errors(tmp_path, monkeypatch, capsys) -> None:
    document = tmp_path / "README.md"
    (tmp_path / "source.py").write_text("pass\n", encoding="utf-8")
    document.write_text(
        '[existing](source.py#L1) [heading](#heading) '
        '[missing](missing.py) [missing fragment](missing.py#L1)\n'
        'WHISPER_LANG\n', encoding="utf-8",
    )
    monkeypatch.setattr(check_docs, "ROOT", tmp_path)
    monkeypatch.setattr(check_docs, "MAINTAINED_DOCS", {"README.md", "required.md"})
    monkeypatch.setattr(check_docs, "tracked_markdown", lambda: [document])
    assert check_docs.main() == 1
    output = capsys.readouterr().out
    assert "missing maintained document: required.md" in output
    assert "contains 'WHISPER_LANG'" in output
    assert "broken local link 'missing.py'" in output
    assert "broken local link 'missing.py#L1'" in output
    assert "broken local link 'source.py#L1'" not in output


@pytest.mark.parametrize("suffix", [":12", ":12:3", ":12#L12", "%3A12"])
def test_source_evidence_resolves_existing_file(tmp_path, suffix) -> None:
    source = tmp_path / "source.py"
    source.write_text("pass\n", encoding="utf-8")
    target = source.as_posix() + suffix
    assert check_docs.local_link_target(tmp_path / "README.md", target) == source


def test_checker_validates_source_evidence_files(tmp_path, monkeypatch, capsys) -> None:
    source = tmp_path / "source.py"
    source.write_text("pass\n", encoding="utf-8")
    document = tmp_path / "README.md"
    document.write_text(
        f'[source]({source.as_posix()}:1) '
        f'[missing]({(tmp_path / "missing.py").as_posix()}:1#L1)',
        encoding="utf-8",
    )
    monkeypatch.setattr(check_docs, "ROOT", tmp_path)
    monkeypatch.setattr(check_docs, "MAINTAINED_DOCS", {"README.md"})
    monkeypatch.setattr(check_docs, "tracked_markdown", lambda: [document])
    assert check_docs.main() == 1
    output = capsys.readouterr().out
    assert f"broken local link '{source.as_posix()}:1'" not in output
    assert f"broken local link '{(tmp_path / 'missing.py').as_posix()}:1#L1'" in output


@pytest.mark.parametrize("target, expected", [
    ("source.py:12", "source.py"),
    ("source.py:12:3#L12", "source.py"),
    ("source.py:note", "source.py:note"),
    ("source.py:12oops", "source.py:12oops"),
])
def test_line_suffix_parsing_is_numeric_and_supports_relative_links(tmp_path, target, expected) -> None:
    assert check_docs.local_link_target(tmp_path / "README.md", target) == tmp_path / expected


def test_checker_accepts_valid_source_evidence_and_links(tmp_path, monkeypatch, capsys) -> None:
    document = tmp_path / "README.md"
    source = tmp_path / "source.py"
    source.write_text("pass\n", encoding="utf-8")
    document.write_text(
        f'[absolute]({source.as_posix()}:1) [relative](source.py:1:2) '
        '[fragment](source.py#L1) [heading](#heading) [web](https://example.com)',
        encoding="utf-8",
    )
    monkeypatch.setattr(check_docs, "ROOT", tmp_path)
    monkeypatch.setattr(check_docs, "MAINTAINED_DOCS", {"README.md"})
    monkeypatch.setattr(check_docs, "tracked_markdown", lambda: [document])
    assert check_docs.main() == 0
    assert "Documentation validation passed (1 tracked Markdown files)." in capsys.readouterr().out


@pytest.mark.parametrize("target", [
    "Z:/yuizaki/python/app.py:559",
    "Z:/yuizaki/python/app.py:559:2",
    "file:///Z:/yuizaki/python/app.py:559",
    "file:///Z:/yuizaki/python/app.py:559#L559",
])
def test_absolute_source_location_uris_resolve_from_checkout_root(tmp_path, monkeypatch, target) -> None:
    checkout = tmp_path / "yuizaki"
    source = checkout / "python" / "app.py"
    source.parent.mkdir(parents=True)
    source.write_text("pass\n", encoding="utf-8")
    document = checkout / "docs" / "README.md"
    document.parent.mkdir()
    monkeypatch.setattr(check_docs, "ROOT", checkout)

    assert check_docs.local_link_target(document, target) == source


def test_absolute_source_location_uri_with_missing_file_remains_broken(tmp_path, monkeypatch, capsys) -> None:
    checkout = tmp_path / "yuizaki"
    document = checkout / "docs" / "README.md"
    document.parent.mkdir(parents=True)
    document.write_text("[missing](file:///E:/yuizaki/python/missing.py:12)", encoding="utf-8")
    monkeypatch.setattr(check_docs, "ROOT", checkout)
    monkeypatch.setattr(check_docs, "MAINTAINED_DOCS", {"README.md"})
    monkeypatch.setattr(check_docs, "tracked_markdown", lambda: [document])

    assert check_docs.main() == 1
    assert "broken local link 'file:///E:/yuizaki/python/missing.py:12'" in capsys.readouterr().out
