"""Run the pinned SDK code that ships with a native plugin."""

import json
import sys
from pathlib import Path


def main() -> int:
    mode = sys.argv.pop(1)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    if mode == "prepare":
        from tokemizer_sdk.local_prepare import main as prepare

        return prepare()
    if mode == "copilot":
        from tokemizer_sdk.copilot import main as copilot

        return copilot()
    from tokemizer_sdk.workspace_setup import workspace_read_response

    payload = sys.stdin.buffer.read(65_537)
    print(json.dumps(workspace_read_response(payload, mode, bundled=True)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
