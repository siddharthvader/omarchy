"""Context OS projection worker. Only a fixed, read-only program may be requested."""
import base64
import gzip
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(os.environ.get("CONTEXT_WORKER_ROOT", "/srv/context-os/worker"))
MODE = os.environ.get("CONTEXT_BACKEND", "qemu")
MOLA_HOME = Path(os.environ.get("MOLA_HOME", Path.home() / ".mola"))
AUTH = Path(os.environ["CONTEXT_BRIDGE_KEY"]).read_text().strip() if MODE == "mola" else None
SLOTS = threading.BoundedSemaphore(2)
IMAGE = "context-worker:1"
PREFIX = "ctx-proj-"

def mola(path, method="GET", payload=None):
    headers = {"Authorization": "Bearer " + (MOLA_HOME / "token").read_text().strip(), "Content-Type": "application/json"}
    req = urllib.request.Request("http://127.0.0.1:4141/v1" + path, method=method, headers=headers,
                                 data=None if payload is None else json.dumps(payload).encode())
    with urllib.request.urlopen(req, timeout=75) as res:
        obj = json.loads(res.read(2_500_000) or b"{}")
        return obj.get("data", obj)

def destroy(machine):
    for attempt in range(3):
        try:
            mola("/machines/" + machine, "DELETE")
            return
        except urllib.error.HTTPError as error:
            if error.code == 404: return
            if attempt == 2: raise
        time.sleep(1)

def reap():
    # A dedicated adapter owns only machines in this namespace on the operator's engine.
    inventory = mola("/machines")
    if isinstance(inventory, dict):
        inventory = inventory.get("machines", [])
    for item in inventory:
        if re.fullmatch(PREFIX + r"[0-9a-f]{32}", item.get("name", "")):
            destroy(item["id"])

def project_mola(task, projection):
    machine = mola("/machines", "POST", {"name": PREFIX + task, "image_ref": IMAGE, "vcpus": 1, "memory_mb": 1536, "disk_gb": 16})["id"]
    path = "/machines/" + machine
    try:
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            status = mola(path)["status"]
            if status == "ready": break
            if status in {"failed", "error", "stopped"}: raise RuntimeError("Worker stopped before registering.")
            time.sleep(1)
        else: raise TimeoutError("Worker readiness deadline expired.")
        mola(path + "/actions", "POST", {"action": "write_file", "path": "/tmp/projection.json", "content": projection.decode()})
        run = mola(path + "/actions", "POST", {"action": "exec", "command": "/usr/local/bin/context-project </tmp/projection.json >/tmp/result.json"})
        if run.get("exit_code") != 0: raise ValueError("Worker rejected the projection.")
        result = mola(path + "/actions", "POST", {"action": "read_file", "path": "/tmp/result.json"})
        return machine, json.loads(base64.b64decode(result["content_base64"], validate=True))
    finally:
        destroy(machine)

def project_qemu(task, projection):
    with tempfile.TemporaryDirectory(prefix="ctx-worker-") as work:
        d = Path(work)
        (d / "input.json").write_bytes(projection)
        extra = subprocess.run(["cpio","--quiet","-o","-H","newc"], cwd=d, input=b"input.json\n", capture_output=True, check=True).stdout
        base = Path(os.environ.get("CONTEXT_INITRD","/opt/context-platform/project.gz")).read_bytes()
        archive = d / "task.gz"
        archive.write_bytes(base + b"\0" * ((-len(base)) % 4) + gzip.compress(extra))
        kvm = os.access("/dev/kvm", os.R_OK | os.W_OK)
        proc = subprocess.run(["qemu-system-x86_64","-name",PREFIX + task,"-machine","q35,accel=" + ("kvm" if kvm else "tcg"),
            "-cpu","host" if kvm else "max","-smp","1","-m","256M","-nodefaults","-no-user-config","-nographic","-no-reboot",
            "-nic","none","-serial","stdio","-kernel",str(ROOT / "kernel"),"-initrd",str(archive),"-append","console=ttyS0 quiet panic=1 reboot=t"],
            capture_output=True, timeout=100, check=True)
        marker = re.search(rb"CTX_BEGIN\r?\n([A-Za-z0-9+/=\r\n]+?)\r?\nCTX_END",proc.stdout)
        if not marker: raise RuntimeError("Worker did not commit a result.")
        return PREFIX + task, json.loads(base64.b64decode(marker[1]))

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass
    def reply(self, status, data):
        raw=json.dumps(data).encode()
        self.send_response(status); self.send_header("Content-Type","application/json"); self.send_header("Content-Length",str(len(raw))); self.end_headers(); self.wfile.write(raw)
    def do_POST(self):
        if self.path != "/project": return self.reply(404, {})
        if AUTH and not hmac.compare_digest(self.headers.get("Authorization",""), "Bearer "+AUTH): return self.reply(403,{})
        if not SLOTS.acquire(blocking=False): return self.reply(429,{"error":"Worker slots are occupied."})
        try:
            size=int(self.headers.get("Content-Length","0"))
            if not 1 <= size <= 900_000: raise ValueError("Invalid input size.")
            envelope=self.rfile.read(size)
            body=json.loads(envelope)
            task=body["id"]
            if not re.fullmatch("[0-9a-f]{32}",task): raise ValueError("Invalid task identifier.")
            projection=json.dumps({"program":body["program"],"rows":body["rows"]},ensure_ascii=False,separators=(",",":")).encode()
            worker, rows = (project_mola if MODE=="mola" else project_qemu)(task,projection)
            return self.reply(200,{"task":task,"requestSha256":hashlib.sha256(envelope).hexdigest(),"rows":rows,"worker":worker,"backend":MODE,"inputSha256":hashlib.sha256(projection).hexdigest(),"destroyed":True})
        except Exception as error:
            print("projection failed:",type(error).__name__,str(error)[:180],flush=True)
            return self.reply(422,{"error":"The isolated worker could not complete the projection."})
        finally: SLOTS.release()

if __name__ == "__main__":
    if MODE == "mola":
        if not AUTH or len(AUTH)<32: raise RuntimeError("The private bridge requires an instance credential.")
        reap()
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("CONTEXT_BRIDGE_PORT","8364"))),Handler).serve_forever()
