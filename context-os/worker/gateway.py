"""A fixed capability broker for the private demo guest. No worker network or disks."""
import copy
import gzip
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path("/srv/context-os/worker")
SLOTS = threading.BoundedSemaphore(2)
FIELDS = {
    "layout": ["gallery", "matrix", "table"],
    "scope": ["all", "pinned"],
    "shoes": ["black", "brown", "both"],
    "jacket": ["all", "olive", "oat", "navy"],
}
SCHEMA = {"type":"object","properties":{k:{"type":"string","enum":v} for k,v in FIELDS.items()},
          "required":list(FIELDS),"additionalProperties":False}

def ask_planner(request):
    # Loading the local GGUF can overlap a user's first click on a cold disk.
    deadline = time.monotonic() + 90
    while True:
        try:
            with urllib.request.urlopen(request, timeout=65) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            if error.code != 503 or time.monotonic() >= deadline:
                raise
        except urllib.error.URLError:
            if time.monotonic() >= deadline:
                raise
        time.sleep(1)

def decide(payload):
    system = """You design a view of a wardrobe dataset. Return a JSON view specification.
There are records for olive, oat and navy jackets paired with black or brown shoes.
For an initial jacket comparison choose gallery, all jackets, black shoes, all records.
For two shoe colors, use matrix and both shoes. "Keep these two", "my picks", or "pinned" means scope pinned.
For source data use table. For a single shoe color use gallery unless user asks for a table.
If only changing layout, retain the current scope, shoes and jacket. Explicit requests override defaults.
Never invent items. The jacket field filters to one jacket, or all. Return only the requested schema."""
    schema=copy.deepcopy(SCHEMA)
    if not payload["pinned"]: schema["properties"]["scope"]["enum"]=["all"]
    initial={"layout":"gallery","scope":"all","shoes":"black","jacket":"all"}
    pairs={"layout":"matrix","scope":"pinned","shoes":"both","jacket":"all"}
    messages=[{"role":"system","content":system},
        {"role":"user","content":"I would like a first look at every jacket for this event."},
        {"role":"assistant","content":json.dumps(initial)},
        {"role":"user","content":"Compare the two I pinned with both pairs of shoes."},
        {"role":"assistant","content":json.dumps(pairs)},
        {"role":"user","content":"Show the same combinations as a table."},
        {"role":"assistant","content":json.dumps({**pairs,"layout":"table"})},
        {"role":"user","content":"Start again, show me my three jackets."},
        {"role":"assistant","content":json.dumps(initial)},
        {"role":"user","content":"Previous view: "+json.dumps(payload["current"] or initial)+
         ". Number of shortlisted jackets: "+str(len(payload["pinned"]))+". Current request: "+payload["intent"]}]
    body = {"messages":messages,"temperature":0,"max_tokens":90,
            "response_format":{"type":"json_schema","json_schema":{"name":"view","strict":True,"schema":schema}}}
    req = urllib.request.Request("http://127.0.0.1:8352/v1/chat/completions",data=json.dumps(body).encode(),
                                 headers={"Content-Type":"application/json"})
    doc = ask_planner(req)
    spec = json.loads(doc["choices"][0]["message"]["content"])
    if set(spec)!=set(FIELDS) or any(spec[k] not in values for k,values in FIELDS.items()):
        raise ValueError("The planner returned an invalid view.")
    # A jacket-only gallery binds one reference shoe to each jacket.
    if spec["layout"]=="gallery" and spec["shoes"]=="both" and not re.search(r"shoe|footwear|loafer|leather|pairing|both colors",payload["intent"],re.I) and not payload["current"]:
        spec["shoes"]="black"
    return spec

def execute(spec, rows, machine):
    if not 1 <= len(rows) <= 36:
        raise ValueError("Invalid projection size.")
    formatted = ["|".join(spec[k] for k in ("scope","shoes","jacket"))]
    known = set()
    for row in rows:
        item, jacket, shoes, pinned = row
        if jacket not in FIELDS["jacket"][1:] or shoes not in ("black","brown") or item != jacket+"-"+shoes or type(pinned)!=bool:
            raise ValueError("Invalid outfit record.")
        known.add(item)
        formatted.append("|".join([item,jacket,shoes,"1" if pinned else "0"]))
    return run_vm(formatted,known,machine)

def run_vm(formatted,known,machine):
    with tempfile.TemporaryDirectory(prefix="context-"+machine+"-") as tmp:
        d=Path(tmp)
        (d/"input").write_text("\n".join(formatted)+"\n")
        extra=subprocess.run(["cpio","--quiet","-o","-H","newc"],cwd=d,input=b"input\n",capture_output=True,check=True).stdout
        archive=d/"job.gz"
        base=(ROOT/"root.gz").read_bytes()
        archive.write_bytes(base+b"\0"*((-len(base))%4)+gzip.compress(extra))
        accelerated = os.access("/dev/kvm", os.R_OK | os.W_OK)
        machine_type = "q35,accel=kvm" if accelerated else "q35,accel=tcg"
        cpu = "host" if accelerated else "max"
        proc=subprocess.run(["qemu-system-x86_64","-name",machine,"-machine",machine_type,
            "-cpu",cpu,"-smp","1","-m","256M","-nodefaults","-no-user-config","-nographic","-no-reboot",
            "-nic","none","-serial","stdio","-kernel",str(ROOT/"kernel"),"-initrd",str(archive),
            "-append","console=ttyS0 quiet panic=1 reboot=t"],capture_output=True,timeout=75)
        lines=proc.stdout.decode(errors="replace").splitlines()
        if "CONTEXT_WORKER_DONE" not in lines:
            raise RuntimeError("The worker did not return its completion marker. "+str(lines[-2:])[:180])
        chosen=[line[5:] for line in lines if line.startswith("LOOK ")]
        if len(chosen)!=len(set(chosen)) or not set(chosen)<=known:
            raise RuntimeError("Worker returned an unknown record.")
        return chosen

class API(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path=="/fit":
            try:
                n=int(self.headers.get("Content-Length","0"))
                if not 1<=n<=5_500_000:raise ValueError("Invalid length")
                req=urllib.request.Request("http://127.0.0.1:8353/fit",data=self.rfile.read(n),headers={"Content-Type":"application/json"})
                with urllib.request.urlopen(req,timeout=1210) as response: data=response.read(2_500_000)
                self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
            except Exception as e:
                print("Fitting:",type(e).__name__,flush=True);self.send_error(422)
            return
        if self.path!="/view" or not SLOTS.acquire(blocking=False):
            self.send_error(503);return
        try:
            n=int(self.headers.get("Content-Length","0"))
            if not 1<=n<=12000: raise ValueError("Invalid request length.")
            data=json.loads(self.rfile.read(n))
            prompt=data["intent"]
            if not isinstance(prompt,str) or not 1<=len(prompt)<=700: raise ValueError("Invalid intention.")
            start=time.monotonic()
            machine="view-"+uuid.uuid4().hex[:8]
            if data.get("kind")=="notes":
                rows=data["rows"]
                if len(rows)>80 or any(not re.fullmatch("[a-f0-9]{12}",r[0]) or len(r[1])>100 for r in rows):raise ValueError("Invalid note projection.")
                schema={"type":"object","properties":{"layout":{"type":"string","enum":["list","cards","table"]},"order":{"type":"string","enum":["entered","newest","alphabetical"]},"heading":{"type":"string","maxLength":80}},"required":["layout","order","heading"],"additionalProperties":False}
                body={"messages":[{"role":"system","content":"Choose a layout and record order as requested. Write a short heading for the view. Default to list and entered order."},{"role":"user","content":prompt}],
                    "temperature":0,"max_tokens":85,"response_format":{"type":"json_schema","json_schema":{"name":"notes","strict":True,"schema":schema}}}
                req=urllib.request.Request("http://127.0.0.1:8352/v1/chat/completions",data=json.dumps(body).encode(),headers={"Content-Type":"application/json"})
                spec=json.loads(ask_planner(req)["choices"][0]["message"]["content"])
                if spec["order"]=="newest":rows=list(reversed(rows))
                if spec["order"]=="alphabetical":rows=sorted(rows,key=lambda r:r[1].casefold())
                t=time.monotonic()
                ids=run_vm(["all|both|all"]+[r[0]+"|record|record|0" for r in rows],{r[0] for r in rows},machine)
            else:
                spec=decide({"intent":prompt,"current":data.get("current"),"pinned":data["pinned"]})
                t=time.monotonic()
                ids=execute(spec,data["rows"],machine)
            out=json.dumps({"spec":spec,"ids":ids,"worker":machine,"model":"Qwen2.5 3B",
                "workerMs":round((time.monotonic()-t)*1000),"elapsedMs":round((time.monotonic()-start)*1000)}).encode()
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(out)));self.end_headers();self.wfile.write(out)
        except Exception as err:
            print(type(err).__name__,str(err)[:230],flush=True)
            self.send_error(422,"Could not create this view.")
        finally:
            SLOTS.release()

if __name__=="__main__":
    ThreadingHTTPServer(("127.0.0.1",8351),API).serve_forever()

