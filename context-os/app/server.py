"""Single-user Context OS service. A durable context owns records, choices and view revisions."""
import json
import mimetypes
import fittings
import notebook
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.request
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE=Path(__file__).resolve().parent
DATA=Path(os.environ.get("CONTEXT_DATA","/var/lib/context-os"))
DB=DATA/"contexts.sqlite"
BRIDGE=os.environ.get("CONTEXT_BROKER","http://127.0.0.1:8351/view")
JACKETS={"olive":"Olive twill","oat":"Oat linen","navy":"Midnight wool"}
SHOES={"black":"Black leather","brown":"Cognac leather"}
STATIC=HERE/"static"

class Conflict(ValueError): pass

@contextmanager
def database():
    db=sqlite3.connect(DB,timeout=5)
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db: yield db
    finally: db.close()

def new_context(db,title,kind="wardrobe"):
    cid=uuid.uuid4().hex[:12]
    db.execute("INSERT INTO contexts VALUES (?,?,0,NULL,NULL,?)",(cid,title,time.time()))
    if kind not in ("blank","wardrobe"):raise ValueError("Unknown template.")
    db.execute("INSERT INTO templates VALUES(?,?)",(cid,kind))
    if kind=="blank":
        event(db,cid,"Created context")
        return cid
    for jacket in JACKETS:
        for shoe in SHOES:
            item=jacket+"-"+shoe
            db.execute("INSERT INTO records VALUES(?,?,?,?,?)",(cid,item,jacket,shoe,"/media/"+item+".webp"))
    event(db,cid,"Opened the sample wardrobe")
    return cid

def event(db,cid,label):
    db.execute("INSERT INTO events(context_id,label,at) VALUES(?,?,?)",(cid,label,time.time()))

def setup():
    DATA.mkdir(parents=True,exist_ok=True)
    with database() as db:
        db.executescript("""
          PRAGMA journal_mode=WAL;
          CREATE TABLE IF NOT EXISTS desktop(key TEXT PRIMARY KEY,value TEXT);
          CREATE TABLE IF NOT EXISTS contexts(id TEXT PRIMARY KEY,title TEXT NOT NULL,revision INTEGER NOT NULL,view_id TEXT,favorite TEXT,created REAL);
          CREATE TABLE IF NOT EXISTS records(context_id TEXT REFERENCES contexts(id),id TEXT,jacket TEXT,shoe TEXT,src TEXT,PRIMARY KEY(context_id,id));
          CREATE TABLE IF NOT EXISTS pins(context_id TEXT REFERENCES contexts(id),jacket TEXT,PRIMARY KEY(context_id,jacket));
          CREATE TABLE IF NOT EXISTS views(id TEXT PRIMARY KEY,context_id TEXT REFERENCES contexts(id),spec TEXT,items TEXT,parent TEXT,prompt TEXT);
          CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,context_id TEXT REFERENCES contexts(id),base_revision INTEGER,status TEXT,prompt TEXT,detail TEXT,at REAL);
          CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,context_id TEXT REFERENCES contexts(id),label TEXT,at REAL);
        """)
        notebook.setup(db)
        fittings.register(db)
        if not db.execute("SELECT 1 FROM contexts LIMIT 1").fetchone(): new_context(db,"Wedding weekend")
        db.execute("UPDATE runs SET status='failed',detail=? WHERE status='running'",(json.dumps({"error":"The desktop restarted. Submit the request again."}),))

def get_context(db,cid):
    row=db.execute("SELECT * FROM contexts WHERE id=?",(cid,)).fetchone()
    if row is None: raise KeyError(cid)
    c=dict(row)
    c["fittings"]=fittings.summary(db,cid)
    notebook.bind(db,c)
    c["records"]=[dict(r) for r in db.execute("SELECT id,jacket,shoe,src FROM records WHERE context_id=? ORDER BY rowid",(cid,))]
    c["pins"]=[r[0] for r in db.execute("SELECT jacket FROM pins WHERE context_id=? ORDER BY rowid",(cid,))]
    c["view"]=None
    if c["view_id"]:
        r=db.execute("SELECT * FROM views WHERE id=? AND context_id=?",(c["view_id"],cid)).fetchone()
        c["view"]={"id":r["id"],"parent":r["parent"],"spec":json.loads(r["spec"]),"items":json.loads(r["items"]),"prompt":r["prompt"]}
    c["events"]=[dict(r) for r in db.execute("SELECT label,at FROM events WHERE context_id=? ORDER BY id DESC LIMIT 20",(cid,))]
    c["runs"]=[{**dict(r),"detail":json.loads(r["detail"])} for r in db.execute("SELECT id,status,prompt,detail,at FROM runs WHERE context_id=? ORDER BY at DESC LIMIT 8",(cid,))]
    return c

def check_revision(c,expected):
    if type(expected)!=int or c["revision"]!=expected:
        raise Conflict("The context changed. Review its latest state and try again.")

def run_job(cid,job,base,prompt,c):
    try:
        payload={"intent":prompt,"current":c["view"]["spec"] if c["view"] else None,"pinned":c["pins"],
                 "rows":[[r["id"],r["jacket"],r["shoe"],r["jacket"] in c["pins"]] for r in c["records"]]}
        if c["kind"]=="blank":
            payload={"kind":"notes","intent":prompt,"current":c["view"]["spec"] if c["view"] else None,
                "rows":[[r["id"],r["title"]] for r in c["notes"]]}
        req=urllib.request.Request(BRIDGE,data=json.dumps(payload).encode(),headers={"Content-Type":"application/json"})
        with urllib.request.urlopen(req,timeout=250) as res: out=json.loads(res.read(10000))
        spec=out["spec"]; ids=out["ids"]
        if c["kind"]=="blank":
            notebook.validate(c,spec,ids)
        else:
            enums={"layout":["gallery","matrix","table"],"scope":["all","pinned"],"jacket":["all",*JACKETS],"shoes":["both",*SHOES]}
            if set(spec)!=set(enums) or any(v not in enums[k] for k,v in spec.items()): raise ValueError("The proposed layout failed validation.")
            expected_ids=[r["id"] for r in c["records"] if (spec["scope"]=="all" or r["jacket"] in c["pins"]) and
                  (spec["shoes"]=="both" or r["shoe"]==spec["shoes"]) and (spec["jacket"]=="all" or spec["jacket"]==r["jacket"])]
            if ids!=expected_ids: raise ValueError("The worker output did not match its inputs.")
            if not ids: raise ValueError("This selection has no looks. Pin a jacket or ask for all three.")
        with database() as db:
            db.execute("BEGIN IMMEDIATE")
            check_revision(get_context(db,cid),base)
            view=uuid.uuid4().hex
            db.execute("INSERT INTO views VALUES(?,?,?,?,?,?)",(view,cid,json.dumps(spec),json.dumps(ids),c["view_id"],prompt))
            db.execute("UPDATE contexts SET view_id=?,revision=revision+1 WHERE id=?",(view,cid))
            detail={k:out[k] for k in ("worker","model","workerMs","elapsedMs")}
            db.execute("UPDATE runs SET status='completed',detail=? WHERE id=?",(json.dumps(detail),job))
            event(db,cid,"Saved "+spec["layout"]+" view · "+str(len(ids))+(" records" if c["kind"]=="blank" else " looks"))
    except Exception as err:
        message=str(err) if isinstance(err,(ValueError,Conflict)) else "The view service is unavailable. Your last saved view is ready to use."
        print("view job",job,type(err).__name__,str(err)[:180],flush=True)
        with database() as db:
            db.execute("UPDATE runs SET status='failed',detail=? WHERE id=?",(json.dumps({"error":message}),job))

def action(cid,body):
    task=None
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        c=get_context(db,cid);check_revision(c,body.get("revision"))
        op=body.get("action");value=body.get("value")
        if op=="intent":
            if not isinstance(value,str) or not 1<=len(value.strip())<=700: raise ValueError("Enter a request of 1–700 characters.")
            if db.execute("SELECT 1 FROM runs WHERE context_id=? AND status='running'",(cid,)).fetchone(): raise Conflict("A view is already being prepared.")
            job=uuid.uuid4().hex[:12]
            db.execute("INSERT INTO runs VALUES(?,?,?,'running',?,?,?)",(job,cid,c["revision"],value,"{}",time.time()))
            task=(cid,job,c["revision"],value,c)
        elif op=="note" and c["kind"]=="blank":
            notebook.add(db,c,value);event(db,cid,"Added note")
        elif op=="pin" and value in JACKETS:
            if value in c["pins"]:
                db.execute("DELETE FROM pins WHERE context_id=? AND jacket=?",(cid,value));event(db,cid,"Unpinned "+JACKETS[value])
            else:
                db.execute("INSERT INTO pins VALUES(?,?)",(cid,value));event(db,cid,"Pinned "+JACKETS[value])
        elif op=="favorite" and value in {r["id"] for r in c["records"]}:
            fav=None if value==c["favorite"] else value
            db.execute("UPDATE contexts SET favorite=? WHERE id=?",(fav,cid))
            event(db,cid,"Saved favorite · "+value if fav else "Cleared favorite")
        elif op=="undo" and c["view"]:
            db.execute("UPDATE contexts SET view_id=? WHERE id=?",(c["view"]["parent"],cid))
            event(db,cid,"Restored previous view")
        else: raise ValueError("Unknown action or record.")
        if op!="intent": db.execute("UPDATE contexts SET revision=revision+1 WHERE id=?",(cid,))
    if task: threading.Thread(target=run_job,args=task,daemon=True).start()

class HTTP(BaseHTTPRequestHandler):
    def reply(self,data,status=200,mime="application/json"):
        if mime=="application/json": data=json.dumps(data).encode()
        self.send_response(status);self.send_header("Content-Type",mime);self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store" if mime=="application/json" else "no-cache")
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Content-Security-Policy","default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers();self.wfile.write(data)
    def do_GET(self):
        path=urlsplit(self.path).path
        with database() as db:
            if path=="/api/desktop":
                r=db.execute("SELECT value FROM desktop WHERE key='active'").fetchone()
                return self.reply({"active":r[0] if r else None})
            if path=="/api/contexts":
                return self.reply([dict(r) for r in db.execute("SELECT id,title FROM contexts ORDER BY created")])
            media=re.fullmatch(r"/api/contexts/([a-f0-9]{12})/fittings/([a-f0-9]{12})/(person|garment|result)",path)
            if media:
                blob=db.execute("SELECT "+media[3]+" FROM fittings WHERE context_id=? AND id=?",(media[1],media[2])).fetchone()
                if not blob or not blob[0]:return self.reply({"error":"Missing photo"},404)
                content=blob[0]
                return self.reply(content,mime="image/webp" if content[:4]==b"RIFF" else "image/jpeg")
            match=re.fullmatch(r"/api/contexts/([a-f0-9]{12})",path)
            if match:
                try: return self.reply(get_context(db,match[1]))
                except KeyError: return self.reply({"error":"Unknown context"},404)
        p=(STATIC/("index.html" if path=="/" else path.lstrip("/"))).resolve()
        if not p.is_relative_to(STATIC) or not p.is_file(): return self.reply({"error":"Missing asset"},404)
        self.reply(p.read_bytes(),mime=mimetypes.guess_type(str(p))[0] or "application/octet-stream")
    def do_POST(self):
        try:
            if self.headers.get("X-Context-OS")!="1": return self.reply({"error":"Invalid request origin"},403)
            n=int(self.headers.get("Content-Length","0"))
            fit=re.fullmatch(r"/api/contexts/([a-f0-9]{12})/fittings",urlsplit(self.path).path)
            if fit:
                if not 1<=n<=5_500_000:raise ValueError("Photos are too large.")
                body=json.loads(self.rfile.read(n));cid=fit[1]
                with database() as db:
                    db.execute("BEGIN IMMEDIATE")
                    get_context(db,cid)
                    fid=fittings.submit(db,cid,body,STATIC)
                threading.Thread(target=fittings.run,args=(database,cid,fid,BRIDGE),daemon=True).start()
                return self.reply({"id":fid},202)
            if not 1<=n<=4500: raise ValueError("Invalid request size")
            body=json.loads(self.rfile.read(n));path=urlsplit(self.path).path
            if path=="/api/focus":
                with database() as db:
                    get_context(db,body.get("id"))
                    db.execute("INSERT OR REPLACE INTO desktop VALUES('active',?)",(body["id"],))
                return self.reply({"ok":True})
            if path=="/api/contexts":
                title=body.get("title")
                if not isinstance(title,str) or not 1<=len(title.strip())<=64: raise ValueError("Use a name of 1–64 characters.")
                with database() as db: cid=new_context(db,title.strip(),body.get("kind","blank"))
            else:
                match=re.fullmatch(r"/api/contexts/([a-f0-9]{12})/actions",path)
                if not match:return self.reply({"error":"Unknown route"},404)
                cid=match[1];action(cid,body)
            with database() as db: self.reply(get_context(db,cid))
        except (ValueError,KeyError,TypeError) as err:
            self.reply({"error":str(err)},409 if isinstance(err,Conflict) else 400)

if __name__=="__main__":
    setup()
    # The shell and SSH tunnel reach the service on guest loopback.
    ThreadingHTTPServer(("127.0.0.1",8271),HTTP).serve_forever()

