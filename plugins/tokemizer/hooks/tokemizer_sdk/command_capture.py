"""Capture one user-authorized command and prepare its output for chat."""

import argparse
import os
import signal
import subprocess
import sys
import time
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import mkdtemp
from threading import Thread
from typing import NamedTuple

from .client import TokemizerClient, _agent_base_url

STREAM_LIMIT = 65_536
FALLBACK_LIMIT = 4096
EXIT_STATUS = "exit-status"


class Capture(NamedTuple):
    code: int
    stdout: bytes
    stderr: bytes
    truncated: bool
    interrupted: bool
    recovery_complete: bool = False


@contextmanager
def _capture_process(argv, root, env):
    options = dict(cwd=root, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
    if os.name != "nt":
        with subprocess.Popen(argv, stdin=subprocess.DEVNULL, start_new_session=True, **options) as child:
            yield child, lambda: os.killpg(child.pid, signal.SIGKILL)
        return

    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateJobObjectW
    create.argtypes, create.restype = [wintypes.LPVOID, wintypes.LPCWSTR], wintypes.HANDLE
    open_process = kernel.OpenProcess
    open_process.argtypes, open_process.restype = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD], wintypes.HANDLE
    assign = kernel.AssignProcessToJobObject
    assign.argtypes, assign.restype = [wintypes.HANDLE, wintypes.HANDLE], wintypes.BOOL
    terminate = kernel.TerminateJobObject
    terminate.argtypes, terminate.restype = [wintypes.HANDLE, wintypes.UINT], wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes, close.restype = [wintypes.HANDLE], wintypes.BOOL

    job = create(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    # The launcher waits for the job assignment before it can run the command.
    launcher = (
        "import subprocess, sys\n"
        "if sys.stdin.buffer.read(1) != b'1': sys.exit(1)\n"
        "try: code = subprocess.call(sys.argv[1:], stdin=subprocess.DEVNULL)\n"
        "except OSError: code = 126\n"
        "sys.exit(code)\n"
    )
    try:
        with subprocess.Popen([sys.executable, "-I", "-S", "-c", launcher, *argv], stdin=subprocess.PIPE, **options) as child:
            try:
                process = open_process(0x0101, False, child.pid)  # PROCESS_SET_QUOTA | PROCESS_TERMINATE.
                if not process:
                    raise ctypes.WinError(ctypes.get_last_error())
                try:
                    if not assign(job, process):
                        raise ctypes.WinError(ctypes.get_last_error())
                finally:
                    close(process)
                child.stdin.write(b"1")
                child.stdin.close()
                yield child, lambda: terminate(job, 1)
            finally:
                child.stdin.close()
                terminate(job, 1)
    finally:
        close(job)


def capture_once(argv, root, timeout, recovery_dir=None, *, stream_limit=STREAM_LIMIT, env=None):
    streams = [bytearray(), bytearray()]
    truncated = [False, False]
    recovery_complete = [False, False]
    # The child has no reason to inherit the transport credential.
    inherited = os.environ if env is None else env
    env = {name: value for name, value in inherited.items() if name.upper() != "TOKEMIZER_API_KEY"}
    with _capture_process(argv, root, env) as (child, stop):
        def drain(pipe, index):
            recovery = None
            name = ("stdout", "stderr")[index]
            try:
                if recovery_dir:
                    try:
                        recovery = (recovery_dir / name).open("xb")
                    except OSError:
                        pass
                while chunk := pipe.read(8192):
                    remaining = stream_limit - len(streams[index])
                    streams[index].extend(chunk[:remaining])
                    truncated[index] |= len(chunk) > remaining
                    if recovery:
                        try:
                            recovery.write(chunk)
                        except OSError:
                            try:
                                recovery.close()
                            except OSError:
                                pass
                            recovery = None
                if recovery:
                    recovery.close()
                    recovery_complete[index] = True
            except (OSError, ValueError):
                truncated[index] = True
            finally:
                if recovery and not recovery.closed:
                    try:
                        recovery.close()
                    except OSError:
                        pass

        threads = [
            Thread(target=drain, args=(pipe, index), daemon=True)
            for index, pipe in enumerate((child.stdout, child.stderr))
        ]
        for thread in threads:
            thread.start()
        interrupted = False
        try:
            code = child.wait(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as exc:
            try:
                stop()
            except ProcessLookupError:
                pass
            child.wait()
            code = 124 if isinstance(exc, subprocess.TimeoutExpired) else 130
            interrupted = True
        drain_deadline = time.monotonic() + 1
        try:
            for thread in threads:
                thread.join(timeout=max(0, drain_deadline - time.monotonic()))
        except KeyboardInterrupt:
            interrupted = True
            code = 130
        retained_pipes = [thread.is_alive() for thread in threads]
        if any(retained_pipes):
            # The launcher may have exited while its descendants still own the pipes.
            # Stop the group the capture created before returning bytes to the caller.
            try:
                stop()
            except ProcessLookupError:
                pass
            drain_deadline = time.monotonic() + 1
            for thread in threads:
                thread.join(timeout=max(0, drain_deadline - time.monotonic()))
    return Capture(
        code if code >= 0 else 128 - code, bytes(streams[0]), bytes(streams[1]),
        any(truncated) or any(retained_pipes), interrupted,
        all(recovery_complete) and not interrupted and not any(retained_pipes),
    )


def _bounded_output(data: bytes) -> str:
    # Strip terminal controls from the policy-filtered preview.
    return "".join(
        ch
        for ch in data[:FALLBACK_LIMIT].decode("utf-8", errors="replace")
        if ch.isprintable() or ch in "\r\n\t"
    )


def _saved_status(code: int, stdout: bytes, stderr: bytes) -> bytes:
    return f"{code}\n{sha256(stdout).hexdigest()}\n{sha256(stderr).hexdigest()}\n".encode(
        "ascii"
    )


def _read_saved_capture(directory: Path) -> Capture:
    status = directory / EXIT_STATUS
    sources = [directory / name for name in ("stdout", "stderr")]
    if any(file.is_symlink() or not file.is_file() for file in (status, *sources)):
        raise ValueError("Incomplete saved capture.")
    with status.open("rb") as saved_status:
        value = saved_status.read(256)
    code = int(value.partition(b"\n")[0])
    if not 0 <= code <= 0xFFFFFFFF:
        raise ValueError("Invalid saved exit status.")
    streams: list[bytes] = []
    for file in sources:
        with file.open("rb") as stream:
            streams.append(stream.read(STREAM_LIMIT + 1))
    truncated = any(len(stream) > STREAM_LIMIT for stream in streams)
    stdout, stderr = (stream[:STREAM_LIMIT] for stream in streams)
    if value != _saved_status(code, stdout, stderr):
        raise ValueError("The saved command streams or exit status changed.")
    return Capture(code, stdout, stderr, truncated, False, True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Run a command once and print compact output for chat")
    parser.add_argument("--root", default=".", type=Path)
    parser.add_argument("--timeout", type=int, choices=range(1, 601), default=60, metavar="SECONDS")
    saved = parser.add_mutually_exclusive_group()
    saved.add_argument("--save-original", type=Path, metavar="DIRECTORY")
    saved.add_argument(
        "--retry-preparation",
        type=Path,
        metavar="CAPTURE",
        help="Prepare a completed saved capture without running its command.",
    )
    parser.add_argument("--authorize-upload", action="store_true")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    argv = args.command[1:] if args.command[:1] == ["--"] else []
    key = os.environ.get("TOKEMIZER_API_KEY")
    if not args.authorize_upload or not key:
        parser.error("Set TOKEMIZER_API_KEY and pass --authorize-upload.")
    if args.retry_preparation and args.command:
        parser.error("--retry-preparation uses a saved capture and takes no command.")
    if not args.retry_preparation and not argv:
        parser.error("Pass -- executable [args] or choose --retry-preparation CAPTURE.")
    try:
        base_url = _agent_base_url()
    except ValueError:
        parser.error("Choose an HTTPS Tokemizer origin.")
    recovery_dir = None
    if args.retry_preparation:
        try:
            captured = _read_saved_capture(args.retry_preparation)
        except (OSError, ValueError):
            print(
                "Saved capture completion_unknown. Preparation was skipped.",
                file=sys.stderr,
            )
            return 1
    else:
        try:
            if args.save_original:
                recovery_dir = Path(mkdtemp(prefix="tokemizer-", dir=args.save_original))
            captured = capture_once(
                argv, args.root.resolve(strict=True), args.timeout, recovery_dir
            )
        except (OSError, ValueError):
            print("Tokemizer could not start that command.", file=sys.stderr)
            return 1
    code, stdout, stderr, truncated, interrupted, recovery_complete = captured

    report = f"Command exit status: {code}"
    if interrupted:
        report += " (timed out)" if code == 124 else " (interrupted)"
    if truncated:
        report += " (capture exceeded its limit or a child retained a pipe)"
    print(report, file=sys.stderr)
    saved_status = False
    if recovery_dir:
        label = "original output" if recovery_complete else "partial or incomplete capture"
        print(f"Local {label}: {recovery_dir}", file=sys.stderr)
        if recovery_complete:
            try:
                with (recovery_dir / EXIT_STATUS).open("xb") as status:
                    status.write(_saved_status(code, stdout, stderr))
                saved_status = True
            except OSError:
                print(
                    "Tokemizer could not save the exit status for preparation retry.",
                    file=sys.stderr,
                )
    if interrupted:
        return code

    # Preserve stream routing and keep a single deadline for both optimizer requests.
    deadline = time.monotonic() + 12
    preparation_failed = False
    for data, stream in ((stdout, sys.stdout), (stderr, sys.stderr)):
        if not data:
            continue
        try:
            timeout = deadline - time.monotonic()
            if timeout <= 0:
                raise TimeoutError()
            text = data.decode("utf-8")
            if "\0" in text:
                raise ValueError("Binary command output cannot be compressed.")
            client = TokemizerClient(base_url, key, timeout=timeout, follow_redirects=False)
            result = client.optimize_tool_output(
                text, tool_name="command_capture", exit_code=code,
                deadline_ms=min(8000, max(25, int(timeout * 1000))),
                compression_contract="equivalent_compression", prompt_retention=False,
            )
            output = result.get("optimized_output")
            stats = result.get("stats") or result
            before, after = stats.get("original_tokens"), stats.get("optimized_tokens")
            savings = stats.get("token_savings")
            if (not isinstance(output, str) or not output.strip()
                    or "\0" in output or "<<tzm:ccr:" in output
                    or type(before) is not int or type(after) is not int or min(before, after) <= 0):
                raise ValueError("A valid standalone result is required.")
            if result.get("action") == "passthrough" or after == before:
                if result.get("action") != "passthrough" or result.get("compression_contract") != "equivalent_compression":
                    raise ValueError("A valid unchanged result is required.")
                if len(output.encode("utf-8")) > FALLBACK_LIMIT:
                    print("Showing a bounded preview of unchanged command output.", file=sys.stderr)
                # Use the server's policy-filtered representation after a successful check.
                output = _bounded_output(output.encode("utf-8"))
            elif (after >= before or text in output
                  or ("token_savings" in stats and (type(savings) is not int or savings <= 0))):
                raise ValueError("A smaller standalone result is required.")
            stream.buffer.write(output.encode("utf-8"))
        except KeyboardInterrupt:
            print("Tokemizer output preparation was cancelled.", file=sys.stderr)
            preparation_failed = True
            break
        except (OSError, ValueError, AttributeError, RuntimeError):
            print("No compact command output was produced for this stream.", file=sys.stderr)
            preparation_failed = True
    if preparation_failed and saved_status:
        print(
            "Use --retry-preparation with the saved capture directory to prepare again.",
            file=sys.stderr,
        )
    return code
