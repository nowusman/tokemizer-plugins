# Copyright (c) 2026 Tokemizer. All rights reserved.
"""Check public registry files against reviewed agent distributions."""

import argparse
import base64
import hashlib
import json
import tarfile
from email.parser import BytesParser
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import ZipFile

NPM_PACKAGES = ("@tokemizer/sdk", "@tokemizer/opencode", "@tokemizer/mcp")


def release_metadata(url: str) -> dict[str, Any] | None:
    try:
        with urlopen(
            Request(url, headers={"Cache-Control": "no-cache"}), timeout=30
        ) as response:
            return json.load(response)
    except HTTPError as error:
        if error.code != 404:
            raise
        return None


def pypi_release_complete(distributions: Path, repository: str) -> bool:
    (source,) = distributions.glob("tokemizer_sdk-*.tar.gz")
    (wheel,) = distributions.glob("tokemizer_sdk-*.whl")
    version = source.name.removeprefix("tokemizer_sdk-").removesuffix(".tar.gz")
    if wheel.name != f"tokemizer_sdk-{version}-py3-none-any.whl":
        raise ValueError("The Python distributions must have the same version.")
    with ZipFile(wheel) as archive:
        metadata = archive.read(f"tokemizer_sdk-{version}.dist-info/METADATA")
    with tarfile.open(source, "r:gz") as archive:
        source_metadata = archive.extractfile(f"tokemizer_sdk-{version}/PKG-INFO")
        if source_metadata is None:
            raise ValueError("The Python source archive is missing its metadata.")
        for payload in (metadata, source_metadata.read()):
            project = BytesParser().parsebytes(payload, headersonly=True)
            if (
                project["Name"] != "tokemizer-sdk"
                or project["Version"] != version
                or f"Repository, https://github.com/{repository}"
                not in project.get_all("Project-URL", [])
            ):
                raise ValueError(
                    "Python package identity or publishing repository does not match."
                )
    expected = {
        file.name: hashlib.sha256(file.read_bytes()).hexdigest()
        for file in (source, wheel)
    }
    release = release_metadata(
        f"https://pypi.org/pypi/tokemizer-sdk/{quote(version, safe='')}/json"
    )
    if release is None:
        return False
    published = set()
    for file in release["urls"]:
        name = file["filename"]
        if (
            name not in expected
            or file["digests"]["sha256"] != expected[name]
            or file.get("yanked")
        ):
            raise ValueError(
                f"PyPI has a different or withdrawn {name} for {version}. "
                "Bump the shared release version before publishing changed packages."
            )
        published.add(name)
    return published == expected.keys()


def npm_release_complete(distributions: Path, package: str, repository: str) -> bool:
    prefix = package.removeprefix("@").replace("/", "-")
    (tarball,) = distributions.glob(f"{prefix}-*.tgz")
    with tarfile.open(tarball, "r:gz") as archive:
        metadata = archive.extractfile("package/package.json")
        if metadata is None:
            raise ValueError("The reviewed tarball is missing its package manifest.")
        manifest = json.load(metadata)
    if (
        manifest["name"] != package
        or manifest["repository"]["url"] != f"git+https://github.com/{repository}.git"
    ):
        raise ValueError("Package name or publishing repository does not match.")
    version = manifest["version"]
    release = release_metadata(
        f"https://registry.npmjs.org/{quote(package, safe='@')}/{quote(version, safe='')}"
    )
    if release is None:
        return False
    integrity = "sha512-" + base64.b64encode(
        hashlib.sha512(tarball.read_bytes()).digest()
    ).decode("ascii")
    if (
        release["name"] != package
        or release["version"] != version
        or release["dist"]["integrity"] != integrity
    ):
        raise ValueError(
            f"npm has a different tarball for {package}@{version}. "
            "Bump the shared release version before publishing changed packages."
        )
    return True


def mcp_release_complete(distributions: Path, repository: str) -> bool:
    manifest = json.loads((distributions / "server.json").read_bytes())
    name, version = manifest["name"], manifest["version"]
    if (
        name != "com.tokemizer/agent"
        or manifest["repository"]["url"] != f"https://github.com/{repository}"
    ):
        raise ValueError("MCP server identity or publishing repository does not match.")
    release = release_metadata(
        f"https://registry.modelcontextprotocol.io/v0.1/servers/{quote(name, safe='')}"
        f"/versions/{quote(version, safe='')}"
    )
    if release is None:
        return False
    published = release["server"]
    status = (
        release.get("_meta", {})
        .get("io.modelcontextprotocol.registry/official", {})
        .get("status")
    )
    # The registry can normalize the schema reference and add repository metadata.
    fields = manifest.keys() - {"$schema", "repository"}
    if (
        status != "active"
        or any(published.get(field) != manifest[field] for field in fields)
        or any(
            published.get("repository", {}).get(key) != value
            for key, value in manifest["repository"].items()
        )
        or ("packages" not in manifest and published.get("packages"))
    ):
        raise ValueError(
            f"MCP Registry has a different or inactive record for {name}@{version}. "
            "Bump the shared release version before publishing changed metadata."
        )
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "package",
        choices=("tokemizer-sdk", *NPM_PACKAGES, "mcp", "preflight"),
    )
    parser.add_argument("distributions", type=Path)
    parser.add_argument("repository")
    args = parser.parse_args()
    if args.package == "preflight":
        # An absent release can be published. Any conflicting file must stop
        # the entire candidate before public downloads or tags change.
        pypi_release_complete(args.distributions, args.repository)
        for package in NPM_PACKAGES:
            npm_release_complete(args.distributions, package, args.repository)
        mcp_release_complete(args.distributions, args.repository)
        return
    if args.package == "tokemizer-sdk":
        complete = pypi_release_complete(args.distributions, args.repository)
    elif args.package == "mcp":
        complete = mcp_release_complete(args.distributions, args.repository)
    else:
        complete = npm_release_complete(
            args.distributions, args.package, args.repository
        )
    print("true" if complete else "false")


if __name__ == "__main__":
    main()
