"""Verify previously built artifacts and upload them to the fork's draft release."""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TAG = "context-os-v0.1.0"
IMAGE = "context-os-0.1.0-x86_64.qcow2"
PACKAGE = "context-os-0.1.0-1-any.pkg.tar.zst"
REPO = os.environ["GITHUB_REPOSITORY"]


def gh(*args):
    return subprocess.check_output(["gh", *args, "--repo", REPO], text=True).strip()


def read_artifact(url, destination, image_hash=None):
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Expected an HTTPS artifact source")
    digest = hashlib.sha256()
    req = urllib.request.Request(url, headers={"User-Agent": "Context-OS-release"})
    with urllib.request.urlopen(req, timeout=120) as response, destination.open("wb") as out:
        while chunk := response.read(4 * 1024 * 1024):
            digest.update(chunk)
            if image_hash is not None:
                image_hash.update(chunk)
            out.write(chunk)
    return digest.hexdigest()


if gh("release", "view", TAG, "--json", "isDraft", "--jq", ".isDraft") != "true":
    raise SystemExit("Create the draft release before uploading")
sources = json.loads(os.environ.pop("CONTEXT_OS_RELEASE_SOURCES"))
parts = [f"{IMAGE}.part{i:02d}" for i in range(5)]
if set(sources) != set(parts + [PACKAGE]):
    raise SystemExit("Expected the five image parts and Arch package")
manifest = ROOT / "releases" / "0.1.0.sha256"
expected = {name: digest for digest, name in (line.split() for line in manifest.read_text().splitlines())}
with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory)
    image_hash = hashlib.sha256()
    checksums = []
    for name in parts:
        path = tmp / name
        digest = read_artifact(sources[name]["url"], path, image_hash)
        if digest != sources[name]["sha256"]:
            raise ValueError(f"Checksum mismatch for {name}")
        checksums.append(f"{digest}  {name}\n")
        gh("release", "upload", TAG, str(path), "--clobber")
        path.unlink()
    if image_hash.hexdigest() != expected[IMAGE]:
        raise ValueError("Assembled image differs from the tested build")
    pkg = tmp / PACKAGE
    if read_artifact(sources[PACKAGE]["url"], pkg) != expected[PACKAGE]:
        raise ValueError("Unexpected Arch package")
    (tmp / "PARTS.sha256").write_text("".join(checksums))
    shutil.copyfile(manifest, tmp / "SHA256SUMS")
    files = [pkg, tmp / "PARTS.sha256", tmp / "SHA256SUMS", ROOT / "bin" / "fetch-image",
             ROOT / "bin" / "run-vm", ROOT / "NOTICE.txt"]
    gh("release", "upload", TAG, *(str(p) for p in files), "--clobber")
