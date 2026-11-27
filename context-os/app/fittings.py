"""Context-owned input photos, generated artifacts and their provenance."""
import base64
import json
import re
import threading
import time
import urllib.request
import uuid
from pathlib import Path

def register(db):
    db.execute("""CREATE TABLE IF NOT EXISTS fittings(
      id TEXT PRIMARY KEY,context_id TEXT REFERENCES contexts(id),label TEXT,photo_type TEXT,
      status TEXT,person BLOB,garment BLOB,result BLOB,detail TEXT,created REAL)""")
    db.execute("UPDATE fittings SET status='failed',detail='Interrupted by desktop restart. Retry with the saved inputs.' WHERE status='running'")

def summary(db,cid):
    return [dict(row) for row in db.execute("SELECT id,label,status,detail,created FROM fittings WHERE context_id=? ORDER BY created DESC",(cid,))]

def decode(value,static):
    if not isinstance(value,str):raise ValueError("Choose both photos.")
    if re.fullmatch(r"sample:(olive|oat|navy)-(black|brown)",value):
        return (static/"media"/(value[7:]+".webp")).read_bytes()
    data=base64.b64decode(value,validate=True)
    if not 1<=len(data)<=2_000_000 or not data.startswith(b"\xff\xd8\xff"):raise ValueError("Choose a JPEG photo under 2 MB.")
    return data

def submit(db,cid,body,static):
    if db.execute("SELECT 1 FROM fittings WHERE status='running'").fetchone():raise ValueError("A fitting is already running. Try again after it finishes.")
    if body.get("retry"):
        row=db.execute("SELECT id FROM fittings WHERE context_id=? AND id=? AND status='failed'",(cid,body["retry"])).fetchone()
        if not row:raise ValueError("No failed fitting found.")
        db.execute("UPDATE fittings SET status='running',detail='' WHERE id=?",(row["id"],))
        return row["id"]
    if db.execute("SELECT COUNT(*) FROM fittings").fetchone()[0]>=100:raise ValueError("The prototype fitting library is full.")
    name=body.get("label","").strip();mode=body.get("photoType")
    if not 1<=len(name)<=64 or mode not in ("model","flat-lay"):raise ValueError("Name the look and choose the garment photo type.")
    person=decode(body.get("person"),static);garment=decode(body.get("garment"),static)
    fid=uuid.uuid4().hex[:12]
    db.execute("INSERT INTO fittings VALUES(?,?,?,?,'running',?,?,NULL,'',?)",(fid,cid,name,mode,person,garment,time.time()))
    return fid

def run(database,cid,fid,bridge):
    start=time.monotonic()
    try:
        with database() as db:
            row=db.execute("SELECT * FROM fittings WHERE context_id=? AND id=?",(cid,fid)).fetchone()
            payload={k:base64.b64encode(row[k]).decode() for k in ("person","garment")}
            payload["photoType"]=row["photo_type"]
        req=urllib.request.Request(bridge.rsplit("/",1)[0]+"/fit",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"})
        with urllib.request.urlopen(req,timeout=1220) as r:out=json.loads(r.read(2_500_000))
        img=base64.b64decode(out["image"],validate=True)
        if not 12<len(img)<2_000_000 or img[:4]!=b"RIFF" or img[8:12]!=b"WEBP":raise ValueError("Invalid result.")
        detail="FASHN VTON v1.5 · 20 steps · "+str(round(time.monotonic()-start))+"s"
        with database() as db:
            db.execute("UPDATE fittings SET status='completed',result=?,detail=? WHERE id=? AND context_id=?",(img,detail,fid,cid))
            db.execute("INSERT INTO events(context_id,label,at) VALUES(?,?,?)",(cid,"Rendered "+row["label"],time.time()))
    except Exception as err:
        with database() as db:db.execute("UPDATE fittings SET status='failed',detail=? WHERE id=?",("The image worker could not finish. Your inputs are saved.",fid))
        print("fitting",fid,type(err).__name__,str(err)[:100],flush=True)

