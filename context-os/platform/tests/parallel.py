"""Verify overlapping disposable workers through a private Mola operator on the host."""

import argparse, json, time, urllib.request
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument("desktop")
p.add_argument("baseline")
p.add_argument("output")
p.add_argument("--mola-home", required=True, type=Path)
a = p.parse_args()


def http(url, body=None, headers=None):
    payload = None if body is None else json.dumps(body).encode()
    h = {"Content-Type": "application/json", **(headers or {})}
    with urllib.request.urlopen(
        urllib.request.Request(url, data=payload, headers=h), timeout=15
    ) as r:
        return json.load(r)


def api(path, body=None):
    return http(a.desktop + "/api/contexts/" + path, body)


template = json.loads(Path(a.baseline).read_text())["template"]
runs = []
for i in (1, 2):
    cid = api(
        template + "/instantiate",
        {"name": "Parallel worker " + str(i), "values": {"filter_0": "open"}},
    )["id"]
    api(
        cid + "/records",
        {"rows": [{"team": "Team " + str(i), "hours": i, "status": "open"}]},
    )
    cap = api(cid)["capabilities"][0]["hash"]
    job = api(cid + "/reuse", {"hash": cap})["id"]
    runs.append((cid, job))
for cid, job in runs:
    api(cid + "/decide", {"id": job, "decision": "allow"})
token = (a.mola_home / "token").read_text().strip()


def machines():
    d = http(
        "http://127.0.0.1:4141/v1/machines",
        headers={"Authorization": "Bearer " + token},
    )["data"]
    if isinstance(d, dict):
        d = d.get("machines", [])
    return [
        x
        for x in d
        if x.get("name") in {"ctx-proj-" + j for _, j in runs}
        and x["status"] not in {"deleted", "stopped"}
    ]


peak = 0
deadline = time.monotonic() + 300
while time.monotonic() < deadline:
    active = machines()
    peak = max(peak, len(active))
    statuses = [api(c)["tasks"][0]["status"] for c, j in runs]
    assert not any(x in ["failed", "stale"] for x in statuses), statuses
    if statuses == ["done", "done"]:
        break
    time.sleep(0.6)
else:
    raise TimeoutError(statuses)
proofs = [api(c)["view"] for c, j in runs]
assert peak == 2 and not machines(), peak
assert [x["rows"][0]["total"] for x in proofs] == [1, 2]
Path(a.output).write_text(
    json.dumps(
        {
            "observedRunningTogether": peak,
            "workers": [x["proof"] for x in proofs],
            "remaining": 0,
        },
        indent=2,
    )
)
