"""Generic text records and view validation for a blank context."""
import uuid

LAYOUTS=("list","cards","table")
ORDERS=("entered","newest","alphabetical")

def setup(db):
    db.execute("CREATE TABLE IF NOT EXISTS templates(context_id TEXT PRIMARY KEY REFERENCES contexts(id),kind TEXT NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,context_id TEXT REFERENCES contexts(id),title TEXT NOT NULL,body TEXT NOT NULL)")

def bind(db,c):
    row=db.execute("SELECT kind FROM templates WHERE context_id=?",(c["id"],)).fetchone()
    c["kind"]=row[0] if row else "wardrobe"
    c["notes"]=[dict(r) for r in db.execute("SELECT id,title,body FROM notes WHERE context_id=? ORDER BY rowid",(c["id"],))]

def add(db,c,value):
    if not isinstance(value,dict):raise ValueError("Invalid note.")
    title=value.get("title","").strip();body=value.get("body","").strip()
    if not 1<=len(title)<=100 or not 1<=len(body)<=2200:raise ValueError("Enter a title and a note.")
    if len(c["notes"])>=80:raise ValueError("This prototype supports 80 notes per context.")
    db.execute("INSERT INTO notes VALUES(?,?,?,?)",(uuid.uuid4().hex[:12],c["id"],title,body))

def validate(c,spec,ids):
    if set(spec)!={"layout","order","heading"} or spec["layout"] not in LAYOUTS or spec["order"] not in ORDERS or not isinstance(spec["heading"],str) or not 1<=len(spec["heading"])<=80:raise ValueError("Invalid view specification.")
    rows=c["notes"]
    if spec["order"]=="newest":rows=list(reversed(rows))
    if spec["order"]=="alphabetical":rows=sorted(rows,key=lambda r:r["title"].casefold())
    if [r["id"] for r in rows]!=ids:raise ValueError("Invalid record binding.")

