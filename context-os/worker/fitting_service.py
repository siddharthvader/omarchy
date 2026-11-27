"""Execute the fixed image-model capability on the private host."""
import base64
import io
import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from PIL import Image,ImageOps

SLOT=threading.Lock()
ROOT=Path("/srv/context-os/fitting")
Image.MAX_IMAGE_PIXELS=12_000_000

def photo(data,path):
    raw=base64.b64decode(data,validate=True)
    if len(raw)>2_000_000: raise ValueError("Photo too large.")
    with Image.open(io.BytesIO(raw)) as im:
        if im.width*im.height>12_000_000 or im.format not in ("JPEG","PNG","WEBP"):raise ValueError("Invalid photo.")
        im=ImageOps.exif_transpose(im).convert("RGB");im.thumbnail((1400,1400));im.save(path,quality=92)

class Fit(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path!="/fit" or not SLOT.acquire(False):self.send_error(409);return
        try:
            n=int(self.headers.get("Content-Length","0"))
            if not 1<=n<=5_500_000:raise ValueError("Invalid size.")
            p=json.loads(self.rfile.read(n))
            mode=p["photoType"]
            if mode not in ("model","flat-lay"):raise ValueError("Unknown garment photo type.")
            with tempfile.TemporaryDirectory(prefix="fitting-") as loc:
                d=Path(loc)
                photo(p["person"],d/"person.jpg");photo(p["garment"],d/"garment.jpg")
                subprocess.run([str(ROOT/".venv/bin/python"),str(Path(__file__).with_name("infer.py")),str(d),mode],check=True,timeout=1200)
                result=(d/"try-on.webp").read_bytes()
            out=json.dumps({"image":base64.b64encode(result).decode(),"model":"FASHN VTON v1.5","steps":20}).encode()
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(out)));self.end_headers();self.wfile.write(out)
        except Exception as e:
            print(type(e).__name__,str(e)[:150],flush=True);self.send_error(422,"Could not render these photos.")
        finally:SLOT.release()

if __name__=="__main__":ThreadingHTTPServer(("127.0.0.1",8353),Fit).serve_forever()

