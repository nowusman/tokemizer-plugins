"""Call the Tokemizer SDK for a file and reader approved in this workspace."""

import os
import subprocess
import sys
from pathlib import Path
from shutil import which


def main() -> None:
    workspace = Path(os.getenv("TOKEMIZER_CURSOR_WORKSPACE", ""))
    filename = os.getenv("TOKEMIZER_CURSOR_READ_FILE")
    tool = os.getenv("TOKEMIZER_CURSOR_READ_TOOL")
    if not workspace.is_absolute() or not (
        filename and tool and os.getenv("TOKEMIZER_API_KEY")
    ):
        print("{}")
        return
    helper = which("tokemizer-cursor-result")
    if not helper or not Path(helper).is_absolute():
        print("{}")
        return
    try:
        result = subprocess.run(
            [helper, "--authorize-upload", "--tool", tool, "--path", filename],
            stdin=sys.stdin.buffer,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=workspace,
            timeout=5,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        print("{}")
        return
    sys.stdout.buffer.write(result.stdout)


if __name__ == "__main__":
    main()
