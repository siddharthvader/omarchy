"""Exercise the running Omarchy Chromium shell via a private, test-only CDP forward."""

import argparse
import base64
import hashlib
import json
from pathlib import Path
import time
import urllib.request
import websocket


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--desktop", required=True)
    parser.add_argument("--cdp", required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--fit", action="store_true")
    args = parser.parse_args()
    out = args.evidence
    out.mkdir(exist_ok=True, parents=True)

    def http(url):
        with urllib.request.urlopen(url, timeout=12) as r:
            return json.load(r)

    def until(fn, timeout=180):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                result = fn()
                if result:
                    return result
            except (OSError, StopIteration, IndexError):
                pass
            time.sleep(0.5)
        raise TimeoutError(fn)

    pages = until(lambda: http(args.cdp + "/json/list"))
    target = next(
        t for t in pages if t.get("url", "").startswith("http://127.0.0.1:8271/")
    )
    path = target["webSocketDebuggerUrl"].split("/devtools/", 1)[1]
    ws = websocket.create_connection(
        args.cdp.replace("http://", "ws://") + "/devtools/" + path,
        suppress_origin=True,
        timeout=15,
    )
    seq = 0

    def rpc(method, params=None):
        nonlocal seq
        seq += 1
        ws.send(json.dumps({"id": seq, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws.recv())
            if msg.get("id") == seq:
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                return msg["result"]

    def js(expr):
        result = rpc("Runtime.evaluate", {"expression": expr, "returnByValue": True})
        if "exceptionDetails" in result:
            raise RuntimeError(result["exceptionDetails"])
        return result["result"].get("value")

    def button(label, scope="document"):
        expr = f"Array.from(({scope}).querySelectorAll('button')).find(e=>e.textContent.trim()==={json.dumps(label)}&&!e.disabled)"
        until(lambda: js("Boolean(" + expr + ")"))
        js("(" + expr + ").click()")

    def fill(selector, value):
        el = "document.querySelector(" + json.dumps(selector) + ")"
        until(lambda: js("Boolean(" + el + ")"))
        js(
            "(()=>{const e="
            + el
            + "; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,"
            + json.dumps(value)
            + ");e.dispatchEvent(new Event('input',{bubbles:true}));})()"
        )

    def snap(name):
        shot = rpc("Page.captureScreenshot", {"format": "png", "fromSurface": True})
        (out / name).write_bytes(base64.b64decode(shot["data"]))

    def at_workspace():
        return js("!!document.querySelector('#intent')")

    button("Context OS")
    until(lambda: js("document.querySelector('h1')?.textContent==='Your contexts'"))
    snap("context-map.png")
    sample = "Array.from(document.querySelectorAll('section')).find(e=>e.querySelector('h2')?.textContent==='Wedding weekend')"
    button("Load sample", sample)
    fill(".dialog input", "Wedding weekend")
    button("Save", "document.querySelector('.dialog')")
    until(at_workspace)
    cid = js("location.hash.slice(1)")

    def state():
        return http(args.desktop + "/api/contexts/" + cid)

    def generate(intent):
        fill("#intent", intent)
        button("Generate")

        def ready():
            t = state()["tasks"][0]
            if t["status"] in ("failed", "stale"):
                raise AssertionError(t)
            return t if t["status"] == "approval" else None

        t = until(ready)
        card = (
            "Array.from(document.querySelectorAll('article.job')).find(e=>e.querySelector('strong')?.textContent==="
            + json.dumps(intent)
            + ")"
        )
        until(lambda: js("Boolean(" + card + ")"))
        button("Approve once", card)

        def finished():
            d = state()
            t = d["tasks"][0]
            if t["status"] in ("failed", "stale"):
                raise AssertionError(t)
            return d if t["status"] == "done" else None

        data = until(finished, 360)
        button("Open view", card)
        until(at_workspace)
        return data["view"]

    first = generate(
        "For a photo comparison, show all records with black shoes in a gallery. Include the fields jacket, shoes and asset."
    )
    assert (
        first["spec"]["display"] == "gallery"
        and len(first["rows"]) == 3
        and all(row["shoes"] == "black" for row in first["rows"])
    ), first
    until(
        lambda: js(
            "document.querySelectorAll('.gallery figure img').length===3 && Array.from(document.querySelectorAll('.gallery img')).every(x=>x.complete && x.naturalWidth>0)"
        )
    )
    snap("outfit-comparison.png")
    for asset in ("olive-black", "navy-black"):
        figure = (
            "Array.from(document.querySelectorAll('figure')).find(e=>e.querySelector('img').alt==="
            + json.dumps(asset)
            + ")"
        )
        button("pinned", figure)
        until(
            lambda: next(
                r["values"]["pinned"]
                for r in state()["records"]
                if r["values"]["asset"] == asset
            )
        )
    second = generate(
        "Keep only the records whose pinned field is true. Display jacket, shoes and asset in a gallery."
    )
    assert {r["asset"] for r in second["rows"]} == {"navy-black", "olive-black"}, second
    snap("pinned-looks.png")
    evidence = {
        "context": cid,
        "first": first["proof"],
        "pinned": second["proof"],
        "records": len(state()["records"]),
    }
    (out / "outfit.json").write_text(json.dumps(evidence, indent=2))
    if args.fit:
        button("Photos")
        until(lambda: js("!!document.querySelector('select[name=garment]')"))
        js(
            "document.querySelector('select[name=person]').value='olive-black';document.querySelector('select[name=garment]').value='navy-brown'"
        )
        fill("input[name=label]", "Navy jacket fitting")
        button("Request fitting")
        button("Approve once")

        def fitted():
            data = state()
            t = next(t for t in data["tasks"] if t["kind"] == "fit")
            if t["status"] == "failed":
                raise AssertionError(t)
            return next(
                (a for a in data["artifacts"] if a["label"] == "Navy jacket fitting"),
                None,
            )

        artifact = until(fitted, 1300)
        with urllib.request.urlopen(
            args.desktop + "/api/contexts/" + cid + "/media/" + artifact["id"]
        ) as res:
            raw = res.read()
        assert raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
        (out / "generated-fitting.webp").write_bytes(raw)
        evidence["fitting"] = {
            "id": artifact["id"],
            "sha256": hashlib.sha256(raw).hexdigest(),
            "bytes": len(raw),
        }
        (out / "outfit.json").write_text(json.dumps(evidence, indent=2))
        button("Open photo")
        until(
            lambda: js(
                "Array.from(document.querySelectorAll('img')).some(i=>i.alt==='Navy jacket fitting'&&i.complete&&i.naturalWidth>0)"
            )
        )
    ws.close()


if __name__ == "__main__":
    main()
