# Copyright (c) 2026 Tokemizer. All rights reserved.
"""Exchange named native release components through the publisher's temporary draft."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import time
from pathlib import Path
from urllib.request import Request, urlopen

REPO = "nowusman/tokemizer-plugins"
API = f"repos/{REPO}"
TARGETS = ("windows-x64", "windows-arm64", "macos-x64", "macos-arm64")
STABLE_VERSION = re.compile(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}")
COMPONENTS = {
    *(f"runtime-{target}" for target in TARGETS),
    *(f"installers-{target}" for target in TARGETS),
    "paste-app-windows-x64",
    "paste-setup-windows-x64",
    "paste-app-macos-x64",
    "paste-app-macos-arm64",
}


def api(path: str, payload: dict | None = None, method: str | None = None) -> dict:
    method = method or ("POST" if payload is not None else "GET")
    args = [
        "gh",
        "api",
        "-H",
        "X-GitHub-Api-Version: 2026-03-10",
        f"{API}/{path}",
        "--method",
        method,
    ]
    if payload is not None:
        args.extend(["--input", "-"])
    result = subprocess.run(
        args,
        input=json.dumps(payload) if payload is not None else None,
        capture_output=True,
        encoding="utf-8",
        timeout=60,
    )
    if result.returncode:
        detail = result.stderr.strip() or f"gh exited with code {result.returncode}."
        if (
            path.endswith("/dispatches")
            and "Resource not accessible by personal access token (HTTP 403)" in detail
        ):
            detail += (
                f"\nSet the Actions permission to Read and write on {REPO} for the owner-issued token "
                "in the private public-plugins environment's PUBLIC_PLUGINS_TOKEN secret."
            )
        raise RuntimeError(f"GitHub {method} {API}/{path} failed. {detail}")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def dispatch(workflow: str, inputs: dict[str, str]) -> int:
    run = api(
        f"actions/workflows/{workflow}/dispatches", {"ref": "main", "inputs": inputs}
    )
    run_id = run.get("workflow_run_id")
    if type(run_id) is not int or run_id <= 0:
        raise RuntimeError(
            f"GitHub accepted the {workflow} request without returning a workflow run ID."
        )
    print(
        f"Public workflow https://github.com/{REPO}/actions/runs/{run_id}", flush=True
    )
    return run_id


def digest(file: Path) -> str:
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def intake(release_id: int) -> dict:
    draft = api(f"releases/{release_id}")
    if (
        draft.get("draft") is not True
        or not re.fullmatch(
            r"tokemizer-build-[1-9][0-9]*-[1-9][0-9]*", draft["tag_name"]
        )
        or draft["author"]["login"] != REPO.split("/")[0]
    ):
        raise ValueError("Expected the repository owner's temporary signing draft.")
    return draft


def transfer(release_id: int, file: Path, *, upload: bool, expected: str = "") -> str:
    """GitHub's recorded digest must agree with the bytes at both ends."""
    assets = [
        item for item in intake(release_id)["assets"] if item["name"] == file.name
    ]
    token = os.environ["GH_TOKEN"]
    if upload:
        expected = digest(file)
        if (
            len(assets) == 1
            and assets[0]["state"] == "starter"
            and assets[0]["size"] == 0
        ):
            api(f"releases/assets/{int(assets[0]['id'])}", method="DELETE")
            assets = []
        if not assets:
            with file.open("rb") as stream:
                req = Request(
                    f"https://uploads.github.com/{API}/releases/{release_id}/assets?name={file.name}",
                    data=stream,
                    method="POST",
                    headers={
                        "Content-Type": "application/octet-stream",
                        "Content-Length": str(file.stat().st_size),
                    },
                )
                req.add_unredirected_header("Authorization", "Bearer " + token)
                with urlopen(req, timeout=300) as response:
                    assets = [json.load(response)]
    if (
        len(assets) != 1
        or assets[0]["state"] != "uploaded"
        or not re.fullmatch(r"sha256:[0-9a-f]{64}", assets[0].get("digest") or "")
    ):
        raise ValueError(f"Missing immutable GitHub asset {file.name}.")
    if (
        file.name.startswith("signed-")
        and assets[0]["uploader"]["login"] != "github-actions[bot]"
    ):
        raise ValueError(
            "A signed response must come from the public Actions workflow."
        )
    recorded = assets[0]["digest"].removeprefix("sha256:")
    if expected and recorded != expected:
        raise ValueError(f"Unexpected GitHub digest for {file.name}.")
    if not upload:
        req = Request(
            f"https://api.github.com/{API}/releases/assets/{int(assets[0]['id'])}",
            headers={"Accept": "application/octet-stream"},
        )
        req.add_unredirected_header("Authorization", "Bearer " + token)
        with urlopen(req, timeout=300) as response, file.open("xb") as stream:
            shutil.copyfileobj(response, stream)
        if digest(file) != recorded:
            raise ValueError(
                f"Downloaded bytes differ from GitHub's digest for {file.name}."
            )
    return recorded


def submit(release_id: int, component: str, folder: Path) -> None:
    draft = intake(release_id)
    expected = transfer(release_id, folder / f"{component}.tar.gz", upload=True)
    signed = folder / f"signed-{component}.tar.gz"
    if any(
        asset["name"] == signed.name and asset["state"] == "uploaded"
        for asset in draft["assets"]
    ):
        transfer(release_id, signed, upload=False)
        return
    run_id = dispatch(
        "agent-sign.yml",
        {"draft": str(release_id), "component": component, "sha256": expected},
    )
    deadline = time.monotonic() + 100 * 60
    while time.monotonic() < deadline:
        status = api(f"actions/runs/{run_id}")
        if (
            status["head_branch"] != "main"
            or status["path"].partition("@")[0] != ".github/workflows/agent-sign.yml"
        ):
            raise ValueError("Expected the public main signing workflow.")
        if status["status"] == "completed":
            if status["conclusion"] != "success":
                raise RuntimeError(
                    f"Public signing for {component} ended with {status['conclusion']}."
                )
            transfer(release_id, signed, upload=False)
            return
        time.sleep(15)
    raise TimeoutError("The public signing run exceeded 100 minutes.")


def validate_payload(directory: Path, component: str, version: str) -> None:
    """Only release products for this phase may be presented to a platform signer."""
    if not STABLE_VERSION.fullmatch(version):
        raise ValueError("Expected a stable release version.")
    windows = "-windows-" in component
    platform = component.split("-", 1)[1]
    if component.startswith("runtime-"):
        ext = ".exe" if windows else ""
        names = {"tokemizer" + ext, "rg" + ext, "NOTICE", "_internal"}
        if component == "runtime-windows-x64":
            names.update({"start.exe", "start.ps1"})
    elif component.startswith("installers-"):
        names = {
            f"tokemizer-{host}-{version}-{platform}{'.exe' if windows else '.app'}"
            for host in ("codex", "antigravity")
        }
    elif component == "paste-setup-windows-x64":
        names = {f"tokemizer-paste-windows-{version}.exe"}
    else:
        names = {"TokemizerPaste.exe" if windows else "TokemizerPaste.app"}
    if {file.name for file in directory.iterdir()} != names:
        raise ValueError(f"Unexpected files in {component}.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    open_draft = commands.add_parser("open")
    open_draft.add_argument("version")
    open_draft.add_argument("public_revision")
    close = commands.add_parser("close")
    close.add_argument("draft", type=int)
    commands.add_parser("publish-registries").add_argument("version")
    for name in ("submit", "receive", "return"):
        operation = commands.add_parser(name)
        operation.add_argument("draft", type=int)
        operation.add_argument("component", choices=sorted(COMPONENTS))
        operation.add_argument("directory", type=Path)
        if name == "receive":
            operation.add_argument("sha256")
    args = parser.parse_args()
    if args.command == "open":
        version = args.version
        revision = subprocess.check_output(
            ["git", "rev-parse", "HEAD^{commit}"], text=True
        ).strip()
        tag = f"tokemizer-build-{int(os.environ['GITHUB_RUN_ID'])}-{int(os.environ['GITHUB_RUN_ATTEMPT'])}"
        if not STABLE_VERSION.fullmatch(version) or not all(
            re.fullmatch(r"[a-f0-9]{40}", v) for v in (revision, args.public_revision)
        ):
            raise ValueError("Expected immutable public and private release revisions.")
        if (
            subprocess.check_output(
                ["gh", "api", "user", "--jq", ".login"], text=True
            ).strip()
            != REPO.split("/")[0]
        ):
            raise ValueError("Use the existing repository owner's release token.")
        draft = api(
            "releases",
            {
                "tag_name": tag,
                "target_commitish": args.public_revision,
                "name": tag,
                "body": f"Tokemizer {version} from {revision}",
                "draft": True,
            },
        )
        print(intake(int(draft["id"]))["id"])
    elif args.command == "close":
        run = int(os.environ["GITHUB_RUN_ID"])
        pages = json.loads(
            subprocess.check_output(
                ["gh", "api", "--paginate", "--slurp", f"{API}/releases?per_page=100"]
            )
        )
        releases = [item for page in pages for item in page]
        if not any(item["id"] == args.draft for item in releases):
            return
        draft = intake(args.draft)
        prefix = f"tokemizer-build-{run}-"
        if not draft["tag_name"].startswith(prefix):
            raise ValueError("This draft belongs to a different build.")
        attempt = int(draft["tag_name"].removeprefix(prefix))
        for item in releases:
            match = re.fullmatch(prefix + r"([1-9][0-9]*)", item["tag_name"])
            if (
                match
                and int(match[1]) < attempt
                and item["draft"]
                and item["body"] == draft["body"]
                and item["author"]["id"] == draft["author"]["id"]
            ):
                api(f"releases/{int(item['id'])}", method="DELETE")
        api(f"releases/{args.draft}", method="DELETE")
    elif args.command == "publish-registries":
        if not STABLE_VERSION.fullmatch(args.version):
            parser.error("Expected a stable release version.")
        dispatch(
            "agent-registry.yml", {"release_tag": f"tokemizer-agent-v{args.version}"}
        )
    elif args.command == "submit":
        submit(args.draft, args.component, args.directory)
    else:
        draft = intake(args.draft)
        public_revision = draft["target_commitish"]
        if not re.fullmatch(r"[a-f0-9]{40}", public_revision):
            raise ValueError("Expected the immutable release automation revision.")
        subprocess.run(
            ["git", "merge-base", "--is-ancestor", public_revision, "HEAD"], check=True
        )
        subprocess.run(
            [
                "git",
                "diff",
                "--quiet",
                public_revision,
                "HEAD",
                "--",
                ".github/workflows/agent-sign.yml",
                ".github/agent_signing.py",
                ".github/actions/sign-agent",
            ],
            check=True,
        )
        revision = re.fullmatch(
            r"Tokemizer (\d+\.\d+\.\d+) from [a-f0-9]{40}", draft["body"]
        )
        if not revision:
            raise ValueError("The signing draft is missing its source and version.")
        directory = args.directory.resolve()
        archive = directory.parent / f"{args.component}.tar.gz"
        tar = (
            str(Path(os.environ["SystemRoot"]) / "System32/tar.exe")
            if os.name == "nt"
            else "/usr/bin/tar"
        )
        if args.command == "receive":
            if not re.fullmatch(r"[a-f0-9]{64}", args.sha256):
                raise ValueError("Expected the private build's SHA-256.")
            transfer(args.draft, archive, upload=False, expected=args.sha256)
            directory.mkdir()
            # Unsigned inputs have no stapling metadata. Keep symlinks inside the payload.
            with tarfile.open(archive) as bundle:
                bundle.extractall(directory, filter="data")
            validate_payload(directory, args.component, revision[1])
        else:
            validate_payload(directory, args.component, revision[1])
            signed = directory.parent / f"signed-{args.component}.tar.gz"
            subprocess.run([tar, "-czf", signed, "."], cwd=directory, check=True)
            transfer(args.draft, signed, upload=True)


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        raise SystemExit(str(error)) from None
