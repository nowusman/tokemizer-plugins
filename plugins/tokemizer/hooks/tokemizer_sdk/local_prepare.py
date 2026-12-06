"""Explicit local preparation for terminals and IDEs with a raw text editor."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from pathlib import Path
from secrets import token_hex

from .client import TokemizerClient, TokemizerError, _agent_base_url
from .command_capture import capture_once
from .workspace import (
    _check_workspace_root,
    _read_workspace_bytes,
    _resolve_workspace_path,
    _workspace_root,
)
from .workspace_symbols import INDEX_SUFFIXES, WorkspaceSymbolIndex, python_symbols

MAX_BYTES = 200_000
MAX_CONTEXT_TOKENS = 32_768
PREPARATION_TIMEOUT = 12
PROTECTED = re.compile(r"<(/)?protect\b([^>]*)>", re.IGNORECASE)
SHA256 = re.compile(r"[a-f0-9]{64}")


@dataclass(frozen=True)
class _PreparedContext:
    text: str
    input_tokens: int
    delivered_tokens: int
    saved_tokens: int
    policy_version: str
    estimated: bool
    representation: str


def _git_environment() -> dict[str, str]:
    # Git's process overrides can make an approved pathspec refer to another worktree.
    return {
        name: value
        for name, value in os.environ.items()
        if not name.upper().startswith("GIT_") and name.upper() != "TOKEMIZER_API_KEY"
    }


def _check_workspace_ignores(base: Path, paths: Iterable[str]) -> None:
    names = ["./" + name for name in sorted(set(paths))]
    if not names:
        return
    ignored = capture_once(
        ["git", "-C", str(base), "check-ignore", "--no-index", "--", *names],
        base,
        3,
        stream_limit=4096,
        env=_git_environment(),
    )
    if ignored.truncated or ignored.interrupted or ignored.code not in (0, 1):
        raise OSError("Workspace Git ignore rules could not be verified.")
    if ignored.code == 0:
        raise ValueError("Choose a file allowed by the workspace Git ignore rules.")


def _workspace_path(root: Path, name: str, *, allow_missing: bool = False) -> Path:
    canonical = _resolve_workspace_path(root, name, allow_missing=allow_missing)
    _check_workspace_ignores(root, [canonical.as_posix()])
    return canonical


def _read_workspace_text(base: Path, relative: Path) -> str:
    return _read_workspace_bytes(base, relative, MAX_BYTES).decode("utf-8")


def _safe_workspace_file(root: Path, name: str) -> tuple[str, str]:
    relative = _workspace_path(root, name)
    return relative.as_posix(), _read_workspace_text(root, relative)


def _workspace_tool_path(root: Path, name: object) -> str | None:
    if not isinstance(name, str):
        return None
    path = Path(name)
    if path.is_absolute():
        if not path.is_relative_to(root):
            return None
        path = path.relative_to(root)
    return path.as_posix()


def _stdin_text() -> str:
    return sys.stdin.buffer.read(MAX_BYTES + 1).decode("utf-8")


def _input(args, *, staged: bool = False) -> str:
    if args.path is None:
        return _stdin_text()
    root = args.root
    if not args.diff:
        return _safe_workspace_file(root, args.path)[1]
    relative = _workspace_path(root, args.path, allow_missing=True)
    _check_workspace_root(root)
    command = [
        "git",
        "--no-optional-locks",
        "-C",
        str(root),
        "--literal-pathspecs",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        *(["--cached"] if staged else []),
        "--",
        relative.as_posix(),
    ]
    completed = capture_once(command, root, 5, stream_limit=MAX_BYTES, env=_git_environment())
    if completed.code or completed.truncated:
        raise ValueError("Choose a diff within the preparation limit.")
    _check_workspace_root(root)
    return completed.stdout.decode("utf-8")


def _protected_spans(text: str) -> list[str] | None:
    spans: list[str] = []
    depth = 0
    start = 0
    for tag in PROTECTED.finditer(text, 0, text.rfind(">") + 1):
        if tag[1]:
            if not depth or tag[2].strip():
                return None
            depth -= 1
            if not depth:
                spans.append(text[start : tag.end()])
        else:
            if not depth:
                start = tag.start()
            depth += 1
    return None if depth else spans


def _workspace_source_outline(
    path: str, text: str, index: WorkspaceSymbolIndex | None = None
) -> str | None:
    suffix = Path(path).suffix.casefold()
    if len(text) < 4_096 or suffix not in INDEX_SUFFIXES or _protected_spans(text) != []:
        return None
    try:
        symbols = (
            python_symbols(text)
            if suffix == ".py"
            else (index or WorkspaceSymbolIndex(1)).symbols(path, text)
        )
    except ImportError:
        return None
    if not symbols:
        return None
    outline = "Source outline. Read exact ranges before editing.\n" + "\n".join(
        f"{first}-{last} {name}" for name, first, last in symbols
    )
    return outline if len(outline.encode("utf-8")) * 4 <= len(text.encode("utf-8")) else None


def prepare_text(text: str, client: TokemizerClient) -> str:
    if not text.strip() or "\0" in text or len(text.encode("utf-8")) > MAX_BYTES:
        raise ValueError("Select nonempty text within the preparation limit.")
    result = client._post(
        "/optimize",
        {
            "prompt": text,
            "pre_send": True,
            "compression_contract": "equivalent_compression",
            "optimization_mode": "conservative",
            "prompt_retention": False,
            "deadline_ms": 8000,
        },
    )
    if not isinstance(result, dict) or result.get("status") != "optimized":
        raise ValueError("A smaller standalone result is required.")
    output = verified_output(text, result)
    privacy_normalized, savings = result.get("privacy_normalized_tokens"), result.get(
        "token_savings"
    )
    if (
        type(privacy_normalized) is not int
        or type(savings) is not int
        or savings != privacy_normalized - result["optimized_tokens"]
    ):
        raise ValueError("A verified compression saving is required.")
    spans = _protected_spans(text)
    if spans is None or spans != _protected_spans(output):
        raise ValueError("Protected spans changed during preparation.")
    return output


def prepare_context(
    text: str,
    client: TokemizerClient,
    budget: int,
    *,
    exact: bool = False,
    instruction: str = "",
    deadline_ms: int = 8000,
    remove_pii: bool = True,
    content_hint: str = "auto",
    query: str = "",
) -> str:
    """Deliver only the text authorized by the versioned context policy."""
    return _prepare_context(
        text,
        client,
        budget,
        exact=exact,
        instruction=instruction,
        deadline_ms=deadline_ms,
        remove_pii=remove_pii,
        content_hint=content_hint,
        query=query,
    ).text


def _prepare_context(
    text: str,
    client: TokemizerClient,
    budget: int,
    *,
    exact: bool = False,
    instruction: str = "",
    deadline_ms: int = 8000,
    remove_pii: bool = True,
    content_hint: str = "auto",
    query: str = "",
) -> _PreparedContext:
    if (
        not text.strip()
        or "\0" in text
        or len(text.encode("utf-8")) > MAX_BYTES
        or not 1 <= budget <= MAX_CONTEXT_TOKENS
    ):
        raise ValueError("Choose a smaller context selection.")
    request_id = token_hex(32)
    result = client._post(
        "/optimize",
        {
            "prompt": text,
            "pre_send": True,
            "draft_policy": "context",
            "draft_request_id": request_id,
            "max_delivered_tokens": budget,
            "content_hint": "pure_code" if exact else content_hint,
            "draft_instruction": instruction,
            **({"query": query} if query else {}),
            "prompt_retention": False,
            "deadline_ms": deadline_ms,
            "remove_pii": remove_pii,
        },
    )
    if not isinstance(result, dict):
        raise ValueError("Context preparation returned an invalid response.")
    status = result.get("status")
    output = result.get("optimized_output")
    receipt = result.get("preparation_receipt")
    prefix = instruction + "\n\n" if instruction else ""
    original = prefix + text
    if (
        isinstance(receipt, dict)
        and receipt.get("draft_request_id") == request_id
        and receipt.get("reason") == "output_budget"
    ):
        raise ValueError("Choose a smaller context selection.")
    if (
        status not in ("optimized", "unchanged")
        or not isinstance(output, str)
        or not output.strip()
        or not output.startswith(prefix)
        or "\0" in output
        or "<<tzm:ccr:" in output
        or not isinstance(receipt, dict)
        or receipt.get("draft_request_id") != request_id
        or type(receipt.get("schema_version")) is not int
        or receipt["schema_version"] != 1
        or receipt.get("status") != status
        or receipt.get("representation") not in ("original", "redacted")
        or not isinstance(receipt.get("tokenizer"), str)
        or not receipt["tokenizer"]
        or type(receipt.get("estimated")) is not bool
    ):
        raise ValueError("Context preparation did not authorize a result.")
    for field in ("operation_id", "source_version", "policy_version"):
        value = receipt.get(field)
        if not isinstance(value, str) or not SHA256.fullmatch(value):
            raise ValueError("Context preparation returned an invalid receipt.")
    counts = tuple(
        receipt.get(field)
        for field in (
            "input_tokens",
            "permitted_tokens",
            "delivered_tokens",
            "saved_tokens",
        )
    )
    if any(type(value) is not int for value in counts):
        raise ValueError("Context preparation returned invalid token counts.")
    input_tokens, permitted, delivered, saved = counts
    spans = _protected_spans(text)
    if (
        input_tokens < 1
        or not 1 <= delivered <= budget
        or saved != permitted - delivered
        or spans is None
        or _protected_spans(output[len(prefix) :]) != spans
        or (
            status == "optimized"
            and (saved <= 0 or delivered >= input_tokens or text in output)
        )
        or (status == "unchanged" and saved != 0)
        or (exact and (status != "unchanged" or output != original))
    ):
        raise ValueError("Context preparation did not authorize a result.")
    source_version = receipt["source_version"]
    if (
        status == "unchanged"
        and source_version != hashlib.sha256(output.encode("utf-8")).hexdigest()
    ) or (
        receipt["representation"] == "original"
        and source_version != hashlib.sha256(original.encode("utf-8")).hexdigest()
    ):
        raise ValueError("Context preparation returned a different source version.")
    return _PreparedContext(
        output, input_tokens, delivered, saved, receipt["policy_version"],
        receipt["estimated"], receipt["representation"],
    )


def verified_output(text, result):
    output = result.get("optimized_output")
    before, after = result.get("original_tokens"), result.get("optimized_tokens")
    savings = result.get("token_savings")
    if (not isinstance(output, str) or not output.strip() or text in output
            or "\0" in output or "<<tzm:ccr:" in output
            or result.get("action") == "passthrough"
            or ("token_savings" in result and (type(savings) is not int or savings <= 0))
            or type(before) is not int or type(after) is not int or not 0 < after < before):
        raise ValueError("A smaller standalone result is required.")
    return output


def _agent_client(key: str, *, timeout: int = PREPARATION_TIMEOUT) -> TokemizerClient:
    return TokemizerClient(
        _agent_base_url(),
        key,
        timeout=timeout,
        follow_redirects=False,
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Prepare selected text before pasting it into your agent"
    )
    parser.add_argument("--root", default=".", help="Approved Git workspace")
    parser.add_argument(
        "--path", help="Explicit workspace-relative file. Default input is stdin."
    )
    parser.add_argument(
        "--match-stdin",
        action="store_true",
        help="Prepare the selected file only if it matches stdin after CRLF normalization.",
    )
    parser.add_argument(
        "--diff",
        action="store_true",
        help="Prepare the selected file's unstaged Git diff.",
    )
    parser.add_argument(
        "--authorize-upload",
        action="store_true",
        help="Allow sending this text to Tokemizer.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--context",
        action="store_true",
        help="Require a typed receipt for agent context.",
    )
    mode.add_argument(
        "--review",
        action="store_true",
        help="Return prepared text and review counts as JSON.",
    )
    mode.add_argument(
        "--check-policy",
        metavar="SHA256",
        help="Verify the current account's preparation policy.",
    )
    args = parser.parse_args()
    if not args.check_policy and (
        not args.authorize_upload or (args.diff and not args.path)
    ):
        parser.error(
            "Authorize the upload explicitly and select a path when preparing a diff."
        )
    if args.match_stdin and (not args.path or args.diff):
        parser.error("Match stdin against an explicit workspace file.")
    key = os.environ.get("TOKEMIZER_API_KEY")
    if not key:
        parser.error("Set TOKEMIZER_API_KEY in the helper's environment.")
    try:
        client = _agent_client(key)
        if args.check_policy:
            if not SHA256.fullmatch(args.check_policy):
                raise ValueError("Invalid preparation policy.")
            return int(
                client._request("GET", "/optimize")["policy_version"]
                != args.check_policy
            )
        if args.path is not None:
            args.root = _workspace_root(args.root)
        text = _input(args)
        if args.match_stdin and (
            text.replace("\r\n", "\n") != _stdin_text().replace("\r\n", "\n")
        ):
            raise ValueError("The file changed after it was attached.")
        if args.review:
            review = asdict(_prepare_context(text, client, MAX_CONTEXT_TOKENS))
            del review["saved_tokens"]
            output = json.dumps(review, ensure_ascii=False)
        elif args.context:
            outline = (
                _workspace_source_outline(args.path, text) if args.match_stdin else None
            )
            output = prepare_context(
                outline or text, client, MAX_CONTEXT_TOKENS, exact=outline is not None
            )
        else:
            output = prepare_text(text, client)
        sys.stdout.buffer.write(output.encode("utf-8"))
        return 0
    except (
        ValueError,
        OSError,
        AttributeError,
        TokemizerError,
        subprocess.SubprocessError,
        KeyboardInterrupt,
    ):
        print(
            "Tokemizer could not prepare the text. No draft was emitted.",
            file=sys.stderr,
        )
        return 1
