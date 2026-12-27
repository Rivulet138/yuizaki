from __future__ import annotations

import re
import subprocess
from pathlib import Path, PureWindowsPath
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
MARKDOWN_LINK = re.compile(r"!?\[[^\]]*\]\(([^)]+)\)")
IGNORED_SCHEMES = ("http://", "https://", "mailto:", "data:", "app://")
MAINTAINED_DOCS = {
    "docs/API.md",
    "docs/ARCHITECTURE.md",
    "docs/CONFIGURATION.md",
    "docs/LINUX.md",
    "docs/QUICKSTART.md",
    "README.md",
    "SECURITY.md",
    "THIRD_PARTY_NOTICES.md",
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "DESIGN.md",
    "PRODUCT.md",
    "services/soulx-svc/README.md",
}
FORBIDDEN_TEXT = {
    "qdrant/qdrant:latest": "Qdrant images must be pinned",
    "MEMORY_BACKEND=inmemory": "fresh installs must keep persistent memory",
    "WHISPER_LANG": "use ASR_LANGUAGE",
    "python/data/memory/memories.db": "the default database is python/data/memory.db",
    "E:/GPT-SoVITS": "do not commit machine-specific example paths",
}


def tracked_markdown() -> list[Path]:
    result = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "--", "*.md"],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    documents: set[Path] = set()
    for line in result.stdout.splitlines():
        path = ROOT / line
        if line and path.exists():
            documents.add(path)
    return sorted(documents)


def local_link_target(document: Path, raw_target: str) -> Path | None:
    target = raw_target.strip().split(maxsplit=1)[0].strip("<>")
    if not target or target.startswith("#") or target.lower().startswith(IGNORED_SCHEMES):
        return None

    parsed = urlsplit(target)
    if parsed.scheme.lower() == "file":
        if parsed.netloc and not re.fullmatch(r"[a-zA-Z]:", parsed.netloc):
            return None
        path_part = f"{parsed.netloc}{parsed.path}" if parsed.netloc else parsed.path
    else:
        path_part = target.split("#", 1)[0]
    path_part = unquote(path_part)
    # Source evidence links may end with an editor-style line and column.
    path_part = re.sub(r":\d+(?::\d+)?$", "", path_part)

    windows_path = PureWindowsPath(path_part)
    if windows_path.is_absolute():
        absolute_path = Path(path_part)
        if absolute_path.exists():
            return absolute_path.resolve()
        path_parts = [part.casefold() for part in windows_path.parts]
        root_name = ROOT.name.casefold()
        if root_name in path_parts:
            root_index = len(path_parts) - 1 - path_parts[::-1].index(root_name)
            relative_parts = windows_path.parts[root_index + 1:]
            return (ROOT.joinpath(*relative_parts)).resolve()
        return absolute_path.resolve()

    resolved = (document.parent / path_part).resolve()
    if resolved.exists():
        return resolved
    path_parts = Path(path_part).parts
    root_name = ROOT.name.casefold()
    matching_root = next(
        (index for index in range(len(path_parts) - 1, -1, -1) if path_parts[index].casefold() == root_name),
        None,
    )
    if matching_root is not None:
        return ROOT.joinpath(*path_parts[matching_root + 1:]).resolve()
    return resolved


def main() -> int:
    errors: list[str] = []
    tracked = tracked_markdown()
    tracked_names = {path.relative_to(ROOT).as_posix() for path in tracked}
    missing_docs = sorted(MAINTAINED_DOCS - tracked_names)
    errors.extend(f"missing maintained document: {name}" for name in missing_docs)

    for document in tracked:
        text = document.read_text(encoding="utf-8")
        relative = document.relative_to(ROOT).as_posix()
        if relative in MAINTAINED_DOCS:
            for forbidden, reason in FORBIDDEN_TEXT.items():
                if forbidden in text:
                    errors.append(f"{relative}: contains {forbidden!r} ({reason})")
        for match in MARKDOWN_LINK.finditer(text):
            target = local_link_target(document, match.group(1))
            if target is not None and not target.exists():
                errors.append(f"{relative}: broken local link {match.group(1)!r}")

    if errors:
        print("Documentation validation failed:")
        for error in errors:
            print(f"- {error}")
        return 1
    print(f"Documentation validation passed ({len(tracked)} tracked Markdown files).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
