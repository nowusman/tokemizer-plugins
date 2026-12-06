"""Run Copilot with opt-in preparation of shell results and selected workspace files."""

from __future__ import annotations

import argparse
import json
import os
import re
import socket
import sys
from functools import partial
from hmac import compare_digest, digest
from pathlib import Path
from secrets import token_bytes
from shutil import which
from typing import TYPE_CHECKING, Any

from .client import TokemizerClient, TokemizerError, _agent_base_url
from .local_prepare import (
    MAX_BYTES,
    MAX_CONTEXT_TOKENS,
    _safe_workspace_file,
    _workspace_source_outline,
    _workspace_tool_path,
    prepare_context,
)
from .local_transport import MAX_CONCURRENT_TOOLS, pooled_context_client

if TYPE_CHECKING:
    from anyio import CapacityLimiter
    from anyio.abc import SocketStream

CHANNEL = "TOKEMIZER_COPILOT_CHANNEL"
HOST = "127.0.0.1"
MAX_EVENT_BYTES = MAX_BYTES * 3
MIN_RESULT_CHARS = 1024
SHELL_EXIT = re.compile(
    r"\r?\n<shellId: [0-9]{1,10} completed with exit code -?[0-9]{1,10}>(?:\r?\n)?\Z"
)
WITHHELD = "Tokemizer could not prepare the shell output."
FILE_WITHHELD = (
    "Tokemizer could not prepare the approved file. Read a smaller range or retry."
)


def _send_hook(event: bytes) -> bytes:
    endpoint = os.environ.get(CHANNEL)
    if not endpoint or not 0 < len(event) <= MAX_EVENT_BYTES:
        return b"{}"
    try:
        port, encoded = endpoint.split(":")
        key = bytes.fromhex(encoded)
        if len(key) != 32:
            return b"{}"
        with socket.create_connection((HOST, int(port)), timeout=4.5) as peer:
            with peer.makefile("rb") as reply:
                nonce = token_bytes(16)
                peer.sendall(nonce)
                if not compare_digest(
                    reply.read(32), digest(key, b"runtime" + nonce, "sha256")
                ):
                    return b"{}"
                peer.sendall(
                    digest(key, b"hook" + nonce, "sha256")
                    + len(event).to_bytes(4, "big")
                    + event
                )
                output = reply.read(MAX_EVENT_BYTES + 1)
        return output if 0 < len(output) <= MAX_EVENT_BYTES else b"{}"
    except (OSError, OverflowError, ValueError):
        return b"{}"


async def _prepare_result(
    event: object,
    root: Path,
    client: TokemizerClient,
    limiter: CapacityLimiter,
    approved_files: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    from anyio import WouldBlock, fail_after, to_thread
    from anyio.lowlevel import checkpoint_if_cancelled

    if (
        not isinstance(event, dict)
        or not isinstance(event.get("cwd"), str)
        or Path(event["cwd"]) != root
    ):
        return {}
    tool = event.get("toolName")
    if tool not in ("bash", "powershell", "view"):
        return {}
    result = event.get("toolResult")
    if (
        not isinstance(result, dict)
        or result.keys() != {"resultType", "textResultForLlm"}
        or result["resultType"] != "success"
        or not isinstance(result["textResultForLlm"], str)
    ):
        return {}
    original = result["textResultForLlm"]
    if not MIN_RESULT_CHARS <= len(original) <= MAX_BYTES:
        return {}
    footer = ""
    file = None
    if tool == "view":
        arguments = event.get("toolArgs")
        if (
            not isinstance(arguments, dict)
            or arguments.keys() - {"path", "forceReadLargeFiles"}
            or type(arguments.get("forceReadLargeFiles", False)) is not bool
        ):
            return {}
        file = _workspace_tool_path(root, arguments.get("path"))
        if file is None or file not in approved_files:
            return {}
        withheld = FILE_WITHHELD
    else:
        exit_line = SHELL_EXIT.search(original)
        if not exit_line:
            return {}
        footer = exit_line[0]
        withheld = WITHHELD + footer
    try:
        limiter.acquire_nowait()
        try:
            with fail_after(3):
                outline = None
                if file is not None:
                    try:
                        _, local_text = await to_thread.run_sync(
                            _safe_workspace_file, root, file
                        )
                    except (OSError, ValueError):
                        return {}
                    await checkpoint_if_cancelled()
                    if original != local_text:
                        return {}
                    outline = await to_thread.run_sync(
                        _workspace_source_outline, file, local_text
                    )
                try:
                    prepared = await to_thread.run_sync(
                        partial(
                            prepare_context,
                            outline or original,
                            client,
                            MAX_CONTEXT_TOKENS,
                            exact=outline is not None,
                            deadline_ms=2500,
                        )
                    )
                finally:
                    await checkpoint_if_cancelled()
        finally:
            limiter.release()
        if prepared == original:
            return {}
        if footer and not prepared.endswith(footer):
            prepared = withheld
    except (ValueError, TokemizerError, TimeoutError, WouldBlock):
        prepared = withheld
    return {"modifiedResult": {**result, "textResultForLlm": prepared}}


async def _run(
    command: list[str],
    root: Path,
    base_url: str,
    api_key: str,
    approved_files: frozenset[str],
) -> int:
    from anyio import (
        BrokenResourceError,
        CapacityLimiter,
        ClosedResourceError,
        EndOfStream,
        IncompleteRead,
        create_task_group,
        create_tcp_listener,
        fail_after,
        move_on_after,
        open_process,
    )
    from anyio.abc import SocketAttribute
    from anyio.streams.buffered import BufferedByteReceiveStream

    key = token_bytes(32)
    limiter = CapacityLimiter(MAX_CONCURRENT_TOOLS)
    disconnected = (BrokenResourceError, ClosedResourceError, EndOfStream, OSError)
    async with (
        pooled_context_client(base_url, api_key) as client,
        await create_tcp_listener(local_host=HOST) as listener,
        create_task_group() as tasks,
    ):

        async def handle(peer: SocketStream) -> None:
            async with peer:
                data = BufferedByteReceiveStream(peer)
                try:
                    with fail_after(1):
                        nonce = await data.receive_exactly(16)
                        await peer.send(digest(key, b"runtime" + nonce, "sha256"))
                        header = await data.receive_exactly(36)
                        size = int.from_bytes(header[32:], "big")
                        if not 0 < size <= MAX_EVENT_BYTES or not compare_digest(
                            header[:32], digest(key, b"hook" + nonce, "sha256")
                        ):
                            return
                        event = json.loads(await data.receive_exactly(size))
                    async with create_task_group() as request:

                        async def stop_on_disconnect() -> None:
                            try:
                                await data.receive(1)
                            except disconnected:
                                pass
                            request.cancel_scope.cancel()

                        request.start_soon(stop_on_disconnect)
                        try:
                            outcome = await _prepare_result(
                                event, root, client, limiter, approved_files
                            )
                            with move_on_after(0.25):
                                await peer.send(
                                    json.dumps(outcome, ensure_ascii=True).encode(
                                        "ascii"
                                    )
                                )
                        except disconnected:
                            pass
                        finally:
                            request.cancel_scope.cancel()
                except (
                    *disconnected,
                    IncompleteRead,
                    TimeoutError,
                    ValueError,
                    RecursionError,
                ):
                    pass

        tasks.start_soon(listener.serve, handle)
        env = {
            name: value
            for name, value in os.environ.items()
            if name.upper() not in ("TOKEMIZER_API_KEY", CHANNEL)
        }
        env[CHANNEL] = f"{listener.extra(SocketAttribute.local_port)}:{key.hex()}"
        async with await open_process(
            command, cwd=root, env=env, stdin=None, stdout=None, stderr=None
        ) as host:
            try:
                return await host.wait()
            finally:
                if host.returncode is None:
                    host.terminate()
                tasks.cancel_scope.cancel()


def main() -> int:
    if sys.argv[1:] == ["--hook"]:
        sys.stdout.buffer.write(_send_hook(sys.stdin.buffer.read(MAX_EVENT_BYTES + 1)))
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument(
        "--plugin", type=Path, help="Start Copilot CLI with the extracted plugin."
    )
    target.add_argument(
        "--vscode", action="store_true", help="Start local VS Code with Copilot."
    )
    parser.add_argument(
        "--authorize-upload",
        action="store_true",
        help="Allow preparation of eligible shell output and selected files.",
    )
    parser.add_argument(
        "--file",
        action="append",
        default=[],
        help="Prepare full reads of this workspace-relative text file. Repeat to approve another file.",
    )
    parser.add_argument("host_args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    api_key = os.environ.get("TOKEMIZER_API_KEY")
    if not api_key or api_key.startswith("${") or not args.authorize_upload:
        parser.error("Set TOKEMIZER_API_KEY and grant consent with --authorize-upload.")
    if not which("tokemizer-copilot"):
        parser.error("Put tokemizer-copilot on PATH.")
    root = Path.cwd().resolve()
    if args.vscode:
        editor = which("code")
        if not editor:
            parser.error("Put the local VS Code command on PATH.")
        if os.name == "nt":
            binary = Path(editor).parent.parent / "Code.exe"
            if not binary.is_file():
                parser.error("Put the local Windows VS Code installation on PATH.")
            editor = str(binary)
        command = [editor, "--new-window", "--wait", str(root)]
    else:
        copilot = which("copilot.exe" if os.name == "nt" else "copilot")
        if not copilot:
            parser.error("Put the Copilot CLI executable on PATH.")
        plugin = args.plugin.resolve()
        if not (plugin / "com.github.copilot/hooks/hooks.json").is_file():
            parser.error("Choose the Copilot plugin folder that contains its hook configuration.")
        command = [copilot, "--plugin-dir", str(plugin)]
    approved_files: set[str] = set()
    for file in args.file:
        try:
            name, _ = _safe_workspace_file(root, file)
        except (OSError, ValueError) as exc:
            parser.error(str(exc))
        approved_files.add(name)
    try:
        base_url = _agent_base_url()
    except ValueError:
        parser.error("Choose an HTTPS Tokemizer origin.")
    try:
        import anyio
        import httpx  # noqa: F401
    except ImportError:
        parser.error("Install the tokemizer-sdk[local] extra to start this helper.")
    forwarded = args.host_args
    if forwarded[:1] == ["--"]:
        forwarded = forwarded[1:]
    try:
        return anyio.run(
            _run,
            [*command, *forwarded],
            root,
            base_url,
            api_key,
            frozenset(approved_files),
        )
    except KeyboardInterrupt:
        return 130
