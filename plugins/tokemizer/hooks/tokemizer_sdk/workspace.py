"""Acquire explicitly selected workspace files before they enter model context."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections.abc import Iterable
from itertools import islice
from pathlib import Path, PureWindowsPath

_MAX_FILES = 32
_MAX_BYTES = 2 * 1024 * 1024
_BACKTICKS = re.compile(r"\x60{3,}")


class _WorkspaceFileTooLarge(ValueError):
    """The file exceeds the local read budget."""


def _workspace_root(root: str | Path) -> Path:
    base = Path(root).resolve(strict=True)
    if not base.is_dir():
        raise ValueError("Choose an existing workspace directory.")
    return base


def _is_excluded(part: str) -> bool:
    normalized = part.rstrip(" .").casefold()
    return (
        not normalized
        or normalized in {".git", ".."}
        or normalized.startswith(".env")
        or ":" in part
        or not part.isprintable()
    )


def _reject_link(path: Path, *, allow_missing: bool = False) -> None:
    try:
        status = path.lstat()
    except FileNotFoundError:
        if allow_missing:
            return
        raise
    if stat.S_ISLNK(status.st_mode) or (
        getattr(status, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise ValueError("Choose a file without symlink or reparse-point traversal.")


def _workspace_relative_path(name: str | Path) -> Path:
    relative = Path(name)
    windows = PureWindowsPath(name)
    if (
        not relative.parts
        or relative.anchor
        or windows.anchor
        or any(_is_excluded(part) for part in (*relative.parts, *windows.parts))
    ):
        raise ValueError("Choose a shared text file relative to the workspace.")
    return relative


def _check_workspace_root(base: Path) -> None:
    if base.resolve(strict=True) != base or not base.is_dir():
        raise ValueError("The approved workspace directory changed.")


def _resolve_workspace_path(
    base: Path, name: str | Path, *, allow_missing: bool = False
) -> Path:
    _check_workspace_root(base)
    relative = _workspace_relative_path(name)
    local = base
    for part in relative.parts:
        local /= part
        _reject_link(local, allow_missing=allow_missing)
    canonical = local.resolve(strict=not allow_missing).relative_to(base)
    if canonical != relative or any(_is_excluded(part) for part in canonical.parts):
        raise ValueError("Choose a file allowed by the workspace source exclusions.")
    return canonical


def _read_workspace_bytes(base: Path, relative: Path, limit: int) -> bytes:
    if os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"):
        # Walk from the filesystem root so a swapped parent cannot redirect the read.
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        directory = os.open(base.anchor, flags)
        try:
            for part in (*base.parts[1:], *relative.parts[:-1]):
                child = os.open(part, flags, dir_fd=directory)
                os.close(directory)
                directory = child
            descriptor = os.open(
                relative.name,
                os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                dir_fd=directory,
            )
        finally:
            os.close(directory)
    else:
        local = base / relative
        if not stat.S_ISREG(local.lstat().st_mode):
            raise ValueError("Choose a regular workspace file.")
        descriptor = os.open(local, os.O_RDONLY | getattr(os, "O_BINARY", 0))

    with os.fdopen(descriptor, "rb") as stream:
        status = os.fstat(stream.fileno())
        if not stat.S_ISREG(status.st_mode):
            raise ValueError("Choose a regular workspace file.")
        if os.name == "nt":
            current = base
            for part in relative.parts:
                current /= part
                _reject_link(current)
            if current.resolve(strict=True) != current or not os.path.samestat(
                current.stat(), status
            ):
                raise ValueError("The approved file changed before it could be read.")
        raw = stream.read(limit + 1) if status.st_size <= limit else None
    if raw is None or len(raw) > limit:
        raise _WorkspaceFileTooLarge(
            "Selected workspace files exceed the local read budget."
        )
    if b"\x00" in raw:
        raise ValueError("Workspace inputs must be UTF-8 text files.")
    return raw


def workspace_inputs(
    root: str | Path,
    paths: Iterable[str | Path],
) -> tuple[str, list[tuple[str, str]]]:
    base = _workspace_root(root)
    requested = tuple(islice(paths, _MAX_FILES + 1))
    if not 1 <= len(requested) <= _MAX_FILES:
        raise ValueError(f"Select between 1 and {_MAX_FILES} workspace files")

    remaining = _MAX_BYTES
    files: dict[str, str] = {}
    for path_value in requested:
        relative = _resolve_workspace_path(base, path_value)
        name = relative.as_posix()
        if name in files:
            continue
        raw = _read_workspace_bytes(base, relative, remaining)
        files[name] = raw.decode("utf-8")
        remaining -= len(raw)

    scope = "local-" + hashlib.sha256(base.as_uri().encode()).hexdigest()[:24]
    return scope, list(files.items())


def repository_bundle(files: Iterable[tuple[str, str]]) -> str:
    parts = []
    for path, content in files:
        fence = chr(96) * max(3, 1 + max((len(m[0]) for m in _BACKTICKS.finditer(content)), default=0))
        needs_separator = bool(content and not content.endswith(("\r", "\n")))
        newline = "\n" if needs_separator else ""
        ending = " [no final newline]" if needs_separator else ""
        parts.append(f"File: {json.dumps(path, ensure_ascii=False)}{ending}\n{fence}\n{content}{newline}{fence}\n")
    return "\n".join(parts)


def repository_source_id(files: Iterable[tuple[str, str]]) -> str:
    # CCR groups revisions by source identity. Distinct file sets in one workspace
    # must remain independently discoverable after subsequent tool reads.
    paths = sorted(path for path, _ in files)
    digest = hashlib.sha256(json.dumps(paths, ensure_ascii=False).encode()).hexdigest()
    return f"workspace:{digest[:24]}"
