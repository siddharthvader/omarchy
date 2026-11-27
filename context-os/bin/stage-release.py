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


def read_artifact(url, destination):
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError("Expected an HTTPS artifact source")
    digest = hashlib.sha256()
    req = urllib.request.Request(url, headers={"User-Agent": "Context-OS-release"})
    with urllib.request.urlopen(req, timeout=120) as response, destination.open("wb") as out:
        while chunk := response.read(4 * 1024 * 1024):
            digest.update(chunk)
            out.write(chunk)
    return digest.hexdigest()


def hashes(path):
    return {name: digest for digest, name in (line.split() for line in path.read_text().splitlines())}


release = json.loads(gh("release", "view", TAG, "--json", "isDraft,assets"))
if not release["isDraft"]:
    raise SystemExit("Create the draft release before uploading")
sources = json.loads(os.environ.pop("CONTEXT_OS_RELEASE_SOURCES"))
manifest = ROOT / "releases" / "0.1.0.sha256"
part_manifest = ROOT / "releases" / "0.1.0.parts.sha256"

expected = hashes(manifest)
parts = hashes(part_manifest)
if set(sources) != set(parts) | {PACKAGE}:
    raise SystemExit("Expected the five image parts and Arch package")
# The REST response includes the digest GitHub computed from the uploaded bytes.
api_path = f"repos/{REPO}/releases/tags/{TAG}"
metadata = json.loads(subprocess.check_output(["gh", "api", api_path], text=True))
uploaded = {asset["name"]: asset.get("digest") for asset in metadata["assets"]
            if asset["state"] == "uploaded"}
with tempfile.TemporaryDirectory() as directory:
    tmp = Path(directory)
    # Small asset URLs expire first. Completed uploads can be reused on retry.
    for name, digest in [(PACKAGE, expected[PACKAGE]), *parts.items()]:
        if uploaded.get(name) == "sha256:" + digest:
            continue
        path = tmp / name
        if read_artifact(sources[name]["url"], path) != digest:
            raise ValueError(f"Checksum mismatch for {name}")
        gh("release", "upload", TAG, str(path), "--clobber")
        path.unlink()
    shutil.copyfile(manifest, tmp / "SHA256SUMS")
    shutil.copyfile(part_manifest, tmp / "PARTS.sha256")
    files = [tmp / "PARTS.sha256", tmp / "SHA256SUMS", ROOT / "bin" / "fetch-image",
             ROOT / "bin" / "run-vm", ROOT / "NOTICE.txt"]
    gh("release", "upload", TAG, *(str(p) for p in files), "--clobber")
