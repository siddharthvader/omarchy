"""Native Context OS launcher and context-scoped desktop app lifecycle."""
import json
import os
import re
import subprocess
import threading
import time
import urllib.request
from urllib.parse import urlparse, parse_qs
from pathlib import Path
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gio, GLib, Gtk, Gdk

API = "http://127.0.0.1:8271/api/"
STATE = Path("/var/lib/context-os/desktop-session.json")
CID = re.compile(r"ctx_[a-f0-9]{32}\Z")
HASH = re.compile(r"[a-f0-9]{16}\Z")

def api(path, body=None):
    raw = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(API+path, data=raw, headers={"Content-Type":"application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise ValueError(json.load(error).get("error", str(error))) from error

def button(label, callback, style=None):
    widget = Gtk.Button(label=label)
    widget.connect("clicked", lambda _: callback())
    if style:
        widget.get_style_context().add_class(style)
    return widget

def label(text, style=None):
    widget = Gtk.Label(label=text, xalign=0)
    widget.set_line_wrap(True)
    if style:
        widget.get_style_context().add_class(style)
    return widget

class Desktop(Gtk.Application):
    def __init__(self):
        super().__init__(application_id="org.contextos.Desktop", flags=Gio.ApplicationFlags.FLAGS_NONE)
        self.window = None
        self.cid = ""
        self.contexts = []
        self.detail = None
        self.processes = {}
        self.observed = set()
        self.ready = False
        self.refreshing = False
        self.refresh_again = False
        self.busy = False
        self.search_state = None
        self.route = None
        self.launch_task = None
        try:
            self.session = json.loads(STATE.read_text())
        except (OSError, ValueError):
            self.session = {"current":"", "apps":[]}
        self.cid = self.session.get("current", "")
        self.hold()

    def save(self):
        STATE.parent.mkdir(exist_ok=True, parents=True)
        temporary = STATE.with_suffix(".tmp")
        temporary.write_text(json.dumps(self.session))
        temporary.chmod(0o600)
        temporary.replace(STATE)

    def do_activate(self):
        if self.window:
            self.window.present()
            self.prompt.grab_focus()
            self.refresh()
            return
        css = Gtk.CssProvider()
        css.load_from_path("/usr/lib/context-platform/desktop.css")
        Gtk.StyleContext.add_provider_for_screen(Gdk.Screen.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self.window = Gtk.ApplicationWindow(application=self, title="Context OS")
        self.window.set_default_size(780, 540)
        self.window.connect("delete-event", lambda *args: self.hide())
        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=14)
        outer.set_border_width(22)
        self.window.add(outer)
        heading = Gtk.Box(spacing=12)
        heading.pack_start(label("Context OS", "brand"), True, True, 0)
        heading.pack_end(button("Desktop", self.hide), False, False, 0)
        outer.pack_start(heading, False, False, 0)
        outer.pack_start(label("What would you like to do?", "headline"), False, False, 0)
        self.prompt = Gtk.Entry(placeholder_text="Ask across your files and workspaces…")
        self.prompt.set_max_length(700)
        self.prompt.connect("activate", lambda _: self.request_app())
        self.prompt.connect("changed", self.prompt_changed)
        prompt_row = Gtk.Box(spacing=10)
        prompt_row.pack_start(self.prompt, True, True, 0)
        self.build = button("Open app", self.request_app, "primary")
        prompt_row.pack_end(self.build, False, False, 0)
        outer.pack_start(prompt_row, False, False, 0)
        self.summary = label("", "muted")
        outer.pack_start(self.summary, False, False, 0)


        self.sources = Gtk.Expander(label="Files & history")
        controls = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        controls.set_border_width(6)
        row = Gtk.Box(spacing=8)
        self.combo = Gtk.ComboBoxText()
        self.combo.connect("changed", self.select_context)
        row.pack_start(self.combo, True, True, 0)
        row.pack_start(button("New workspace", self.new_context), False, False, 0)
        controls.pack_start(row, False, False, 0)
        controls.pack_start(button("Manage files and history", self.open_data), False, False, 0)
        self.sources.add(controls)
        outer.pack_start(self.sources, False, False, 0)
        self.status = label("", "muted")
        outer.pack_start(self.status, False, False, 0)
        scroll = Gtk.ScrolledWindow()
        scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        self.content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        scroll.add(self.content)
        outer.pack_start(scroll, True, True, 0)
        outer.pack_end(label("Super + Shift + Space    Open Context OS", "shortcut"), False, False, 0)
        self.window.show_all()
        self.prompt.grab_focus()
        self.refresh()
        threading.Thread(target=self.listen, daemon=True).start()

    def hide(self):
        self.window.hide()
        return True

    def background(self, work, done):
        def run():
            try:
                result = work()
                GLib.idle_add(done, result)
            except Exception as error:
                GLib.idle_add(self.failed, str(error))
        threading.Thread(target=run, daemon=True).start()

    def failed(self, message):
        self.busy = False
        self.refreshing = False
        self.build.set_sensitive(True)
        self.search_state = "error"
        self.status.set_text(message)
        self.window.present()
        return False

    def listen(self):
        while True:
            try:
                with urllib.request.urlopen(API+"events", timeout=40) as response:
                    for line in response:
                        if line.startswith(b"data:"):
                            GLib.idle_add(self.refresh)
            except (OSError, TimeoutError):
                time.sleep(2)

    def refresh(self):
        if self.refreshing:
            self.refresh_again = True
            return False
        self.refreshing = True
        selected = self.cid
        self.background(lambda: (api("contexts"), api("contexts/"+selected) if selected else None), self.updated)
        return False

    def updated(self, value):
        contexts, detail = value
        self.refreshing = False
        self.contexts = [c for c in contexts if c["type"] != "crystallized"]
        if detail and detail["context"]["id"] != self.cid:
            return self.refresh()
        self.combo.handler_block_by_func(self.select_context)
        self.combo.remove_all()
        self.combo.append("", "Choose files or a workspace")
        for c in self.contexts:
            self.combo.append(c["id"], c["name"])
        self.combo.set_active_id(self.cid)
        self.combo.handler_unblock_by_func(self.select_context)
        self.detail = detail
        for child in self.content.get_children():
            self.content.remove(child)
        if not detail:
            self.summary.set_text("Add files or choose example data in Files & history.")
            self.build.set_sensitive(not self.busy)
            self.content.pack_start(label("Your apps will appear here.", "muted"), False, False, 0)
        else:
            self.summary.set_text(f'Using {detail["context"]["name"]} · {len(detail["records"])} records · {len(detail["artifacts"])} photos')
            self.build.set_sensitive(not self.busy)
            tasks = detail["tasks"]
            pending = [t for t in tasks if t["status"] in ("requested","designing","approval","queued","running")]
            if not self.search_state:
                self.status.set_text("Opening your app…" if pending else "")
            for t in pending[:3]:
                card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
                card.get_style_context().add_class("card")
                card.pack_start(label(t["intent"]), False, False, 0)
                if t["status"] == "approval":
                    cap = next((c for c in detail["capabilities"] if c["hash"]==t["hash"]), None)
                    p = cap["program"] if cap else {}
                    card.pack_start(label("Review access · "+", ".join(p.get("columns", ["selected photos"])), "muted"), False, False, 0)
                    card.pack_start(button("Approve and open", lambda task=t: self.decide(task, "allow"), "primary"), False, False, 0)
                else:
                    card.pack_start(label({"requested":"Designing app", "designing":"Designing app", "queued":"Starting worker", "running":"Preparing your app"}[t["status"]], "muted"), False, False, 0)
                card.pack_start(button("Cancel", lambda task=t: self.decide(task, "cancel")), False, False, 0)
                self.content.pack_start(card, False, False, 0)
            self.content.pack_start(label("Your apps", "section"), False, False, 0)
            for cap in detail["capabilities"]:
                if cap["kind"]=="projection" and not any(v["hash"]==cap["hash"] for v in detail["history"]):
                    continue
                row = Gtk.Box(spacing=10)
                row.get_style_context().add_class("card")
                row.pack_start(label(cap["program"]["title"]), True, True, 0)
                row.pack_end(button("Open", lambda c=cap: self.launch(self.cid,c["hash"])), False, False, 0)
                self.content.pack_start(row, False, False, 0)
            recent = tasks[0] if tasks else None
            if recent and recent["status"] in ("failed","stale") and not self.search_state:
                self.status.set_text(recent["detail"])
            for task in tasks:
                key = task["id"]+":"+task["status"]
                watched = task["id"] == self.launch_task
                if task["status"]=="done" and task["kind"]=="projection" and (watched or (not self.search_state and self.ready and key not in self.observed)):
                    self.busy = False
                    self.search_state = None
                    self.launch_task = None
                    self.prompt.set_text("")
                    self.build.set_sensitive(True)
                    self.launch(self.cid,task["hash"])
                elif watched and task["status"] in ("failed","stale","cancelled"):
                    self.launch_task = None
                    self.failed(task.get("detail") or "This request did not complete.")
                self.observed.add(key)
        self.ready = True
        self.render_global()
        if self.refresh_again:
            self.refresh_again = False
            self.refresh()
        return False

    def select_context(self, combo):
        selected = combo.get_active_id() or ""
        if selected == self.cid:
            return
        self.cid = selected
        self.ready = False
        self.session["current"] = selected
        self.save()
        if selected:
            self.workspace(selected)
            for cid, key in self.session["apps"]:
                if cid==selected:
                    self.launch(cid,key,remember=False)
        self.refresh()

    def workspace(self, cid):
        assert CID.fullmatch(cid)
        subprocess.run(["hyprctl","dispatch",f'hl.dsp.focus({{ workspace = "name:context-{cid[4:12]}" }})'], stdout=subprocess.DEVNULL, check=True)

    def prompt_changed(self, _):
        if not self.busy and self.search_state in ("choosing","missing","error"):
            self.route = None
            self.search_state = None
            self.render_global()

    def request_app(self):
        intent = self.prompt.get_text().strip()
        if not intent or self.busy:
            return
        self.busy = True
        self.route = None
        self.launch_task = None
        self.search_state = "searching"
        self.build.set_sensitive(False)
        self.render_global()
        self.background(lambda: api("discover", {"intent":intent}), self.discovered)

    def discovered(self, route):
        self.route = route
        if route["status"] == "match":
            self.choose_source(route["candidates"][0]["id"])
        else:
            self.busy = False
            self.search_state = "choosing" if route["status"]=="choose" else "missing"
            self.build.set_sensitive(True)
            self.render_global()

    def choose_source(self, cid):
        self.busy = True
        self.search_state = "opening"
        self.build.set_sensitive(False)
        self.render_global()
        route_id = self.route["id"]
        self.background(lambda: api("open", {"route":route_id,"context":cid}), self.requested)

    def requested(self, result):
        self.cid = result["context"]
        self.launch_task = result["task"]
        self.session["current"] = self.cid
        self.save()
        self.search_state = "running"
        self.ready = False
        self.refresh()

    def render_global(self):
        self.summary.set_text("Searches all saved workspaces · No workspace selection needed")
        state = self.search_state
        if state == "error":
            return
        for child in self.content.get_children():
            self.content.remove(child)
        def add(text, style=None):
            self.content.pack_start(label(text, style), False, False, 0)
        if state == "searching":
            self.status.set_text("Finding the relevant files…")
            add("Reading source names, fields and labels with the local model.", "muted")
        elif state in ("choosing", "missing"):
            self.status.set_text("Which source did you mean?" if state=="choosing" else "No matching data yet")
            add(self.route["reason"], "muted")
            for source in self.route["candidates"]:
                text = source["name"]+" · "+str(source["records"])+" records"
                self.content.pack_start(button(text, lambda cid=source["id"]:self.choose_source(cid)), False, False, 0)
            if state=="choosing":
                add("No sandbox starts until you choose a source.", "muted")
        elif state in ("opening","running"):
            self.status.set_text("Preparing your app…")
            detail = self.detail if self.detail and self.detail["context"]["id"]==self.cid else None
            receipt = next((e for e in (detail or {}).get("executions",[]) if e["task"]==self.launch_task), {})
            source = receipt.get("source")
            if source:
                add("Found "+source["name"]+" · "+str(source["records"])+" records", "section")
                add(receipt.get("reason",""), "muted")
            phase = receipt.get("phase", "designing")
            names = {"matched":"Source matched", "designing":"Designing the app",
                "planned":"App ready to compute", "starting":"Starting a temporary sandbox",
                "booting":"Booting an isolated VM", "ready":"Sandbox ready",
                "computing":"Computing with selected fields", "destroying":"Removing the sandbox",
                "destroyed":"Sandbox destroyed · Saving the app", "saved":"App saved · Opening",
                "failed":"App could not finish"}
            add(names.get(phase,phase), "section")
            if receipt.get("worker"):
                resources = receipt.get("resources",{})
                add((receipt.get("backend","")+" · "+receipt["worker"][:12]).upper(), "muted")
                if resources:
                    add(str(resources.get("vcpus",1))+" CPU · "+str(resources.get("memoryMB",0))+" MB RAM · Temporary disk", "muted")
            if receipt.get("fields"):
                add("Read-only access: "+", ".join(receipt["fields"]), "muted")
            add("The app stays. Its computation environment is removed.", "muted")
        else:
            self.status.set_text("")
            add("One prompt. The right files. An app of its own.", "section")
            add("Context OS finds relevant data, computes in a temporary sandbox, then keeps your app and removes the sandbox.", "muted")
            add("Super + Shift + Space works from any desktop or app.", "muted")
        self.content.show_all()

    def decide(self, task, decision):
        cid = self.cid
        self.background(lambda: api("contexts/"+cid+"/decide",{"id":task["id"],"decision":decision}), lambda _:self.refresh())

    def launch(self, cid, key, remember=True):
        if not CID.fullmatch(cid) or not HASH.fullmatch(key):
            return self.failed("Invalid app identifier")
        self.workspace(cid)
        klass="ContextApp-"+cid[4:12]+"-"+key
        clients=json.loads(subprocess.check_output(["hyprctl","-j","clients"]))
        profile=Path.home()/".local/share/context-apps"/(cid+"-"+key)
        def owns(client):
            try:
                args=Path(f'/proc/{client["pid"]}/cmdline').read_bytes().split(b"\0")
                return ("--user-data-dir="+str(profile)).encode() in args
            except (OSError, KeyError):
                return False
        found=next((c for c in clients if owns(c)),None)
        if found:
            subprocess.run(["hyprctl","dispatch",f'hl.dsp.focus({{ window = "address:{found["address"]}" }})'],stdout=subprocess.DEVNULL,check=True)
        elif (cid,key) not in self.processes or self.processes[(cid,key)].poll() is not None:
            self.processes[(cid,key)]=subprocess.Popen([
                "chromium","--ozone-platform=wayland","--no-first-run","--disable-session-crashed-bubble",
                "--class="+klass,"--user-data-dir="+str(profile),
                "--app=http://127.0.0.1:8271/?context="+cid+"&app="+key,
            ],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            if remember and [cid,key] not in self.session["apps"]:
                self.session["apps"].append([cid,key])
                self.save()
        self.hide()

    def open_data(self):
        if not self.cid:
            return
        subprocess.Popen(["chromium", "--ozone-platform=wayland", "--no-first-run",
            "--user-data-dir="+str(Path.home()/".local/share/context-data"),
            "--app=http://127.0.0.1:8271/#"+self.cid],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.hide()

    def new_context(self):
        dialog=Gtk.Dialog(title="New workspace",transient_for=self.window,modal=True)
        dialog.add_buttons("Cancel",Gtk.ResponseType.CANCEL,"Create",Gtk.ResponseType.OK)
        box=dialog.get_content_area()
        box.set_border_width(18);box.set_spacing(12)
        name=Gtk.Entry(placeholder_text="Workspace name")
        box.pack_start(name,False,False,0)
        sample=Gtk.ComboBoxText()
        sample.append("", "Empty workspace")
        try:
            for e in api("examples"):
                sample.append(e["id"],e["name"])
        except Exception as error:
            self.failed(str(error))
        sample.set_active(0)
        box.pack_start(sample,False,False,0)
        dialog.show_all()
        if dialog.run()==Gtk.ResponseType.OK:
            title=name.get_text().strip()
            if title:
                selection = sample.get_active_id() or None
                self.background(lambda:api("contexts",{"name":title,"sample":selection}),self.created)
        dialog.destroy()

    def created(self, c):
        self.cid=c["id"]
        self.session["current"]=self.cid
        self.ready=False
        self.save()
        self.workspace(self.cid)
        self.refresh()

config = Path.home()/".config/hypr/looknfeel.lua"
include = 'dofile("/usr/share/context-os/context-desktop.lua")'
existing = config.read_text() if config.exists() else ""
if include not in existing:
    config.parent.mkdir(parents=True, exist_ok=True)
    with config.open("a") as out:
        out.write("\n"+include+"\n")
    subprocess.run(["hyprctl", "reload"], check=True, stdout=subprocess.DEVNULL)
panel = Path.home()/".config/omarchy/shell.json"
try:
    config_data = json.loads(panel.read_text())
    layout = config_data.get("bar", {}).get("layout", {})
    if not any(item.get("id") == "contextos.launcher" for section in layout.values() if isinstance(section, list) for item in section):
        subprocess.run(["omarchy-shell", "-q", "shell", "rescanPlugins"], stdout=subprocess.DEVNULL)
        subprocess.run(["omarchy", "bar", "put", "contextos.launcher", "--section", "left", "--index", "0"], stdout=subprocess.DEVNULL)
except (OSError, ValueError):
    pass
GLib.set_prgname("org.contextos.Desktop")
Desktop().run(None)
