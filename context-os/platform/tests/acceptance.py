"""Run against a clean, running Context OS using only its normal loopback HTTP API."""

import argparse
import json
import time
import urllib.error
import urllib.request
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8271")
    parser.add_argument("--evidence", required=True, type=Path)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()

    def call(path, body=None):
        req = urllib.request.Request(
            args.url + "/api/" + path,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            raise ValueError(e.read().decode()) from e

    def wait(cid, key, desired):
        deadline = time.monotonic() + 330
        while time.monotonic() < deadline:
            data = call("contexts/" + cid)
            job = next(j for j in data["tasks"] if j["id"] == key)
            if job["status"] == desired:
                return data
            if job["status"] in ("stale", "failed", "cancelled"):
                raise AssertionError(job)
            time.sleep(1)
        raise TimeoutError(key)

    def decide(cid, key, action="allow"):
        return call("contexts/" + cid + "/decide", {"id": key, "decision": action})

    if args.resume:
        evidence = json.loads(args.evidence.read_text())
        run = evidence["replayContext"]
        before = call("contexts/" + run)
        assert before["view"]["rows"] == [{"team": "Print", "total": 11}]
        replay = call("contexts/" + run + "/reuse", {"hash": before["view"]["hash"]})[
            "id"
        ]
        decide(run, replay)
        result = wait(run, replay, "done")["view"]
        assert result["rows"] == before["view"]["rows"]
        evidence["afterRestart"] = result["proof"]
        args.evidence.write_text(json.dumps(evidence, indent=2))
        return
    evidence = {"health": call("health")}
    source = [
        {"team": "Design", "hours": 4, "status": "open"},
        {"team": "Design", "hours": 3, "status": "open"},
        {"team": "Product", "hours": 2, "status": "open"},
        {"team": "Design", "hours": 13, "status": "closed"},
    ]
    cid = call("contexts", {"name": "Studio time review", "rows": source})["id"]
    op = lambda name, body: call("contexts/" + cid + "/" + name, body)
    key = op(
        "request",
        {
            "intent": "Only open status records. Sum hours by team. Show team and total, sorted by total descending in a table."
        },
    )["id"]
    approved = wait(cid, key, "approval")
    assert approved["view"] is None
    evidence["program"] = approved["capabilities"][0]["program"]
    print("Generated program", evidence["program"], flush=True)
    decide(cid, key)
    data = wait(cid, key, "done")
    assert data["view"]["rows"] == [
        {"team": "Design", "total": 7},
        {"team": "Product", "total": 2},
    ], data["view"]
    evidence["first"] = data["view"]["proof"]
    print("Verified first worker", evidence["first"], flush=True)
    template = op("template", {"name": "Hours by team"})["id"]
    template_data = call("contexts/" + template)
    assert (
        not template_data["records"]
        and not template_data["artifacts"]
        and not template_data["tasks"]
    )
    assert '"Design"' not in json.dumps(template_data)
    run = call(
        "contexts/" + template + "/instantiate",
        {"name": "Print studio", "values": {"filter_0": "active"}},
    )["id"]
    dest = lambda name, body: call("contexts/" + run + "/" + name, body)
    empty = call("contexts/" + run)
    assert not empty["records"] and len(empty["capabilities"]) == 1
    dest(
        "records",
        {
            "rows": [
                {"team": "Print", "hours": 6, "status": "active"},
                {"team": "Print", "hours": 5, "status": "active"},
                {"team": "Print", "hours": 19, "status": "archived"},
            ]
        },
    )
    copy = dest("reuse", {"hash": empty["capabilities"][0]["hash"]})["id"]
    decide(run, copy)
    replay = wait(run, copy, "done")["view"]
    assert replay["rows"] == [{"team": "Print", "total": 11}], replay
    evidence.update(
        sourceContext=cid, replayContext=run, template=template, replay=replay["proof"]
    )
    try:
        dest("reuse", {"hash": data["view"]["hash"]})
        raise AssertionError("cross-context capability accepted")
    except ValueError:
        pass
    cancel = dest("reuse", {"hash": replay["hash"]})["id"]
    decide(run, cancel, "cancel")
    assert call("contexts/" + run)["tasks"][0]["status"] == "cancelled"
    stale = dest("reuse", {"hash": replay["hash"]})["id"]
    dest("records", {"rows": [{"team": "Print", "hours": 0, "status": "active"}]})
    try:
        decide(run, stale)
        raise AssertionError("stale approval accepted")
    except ValueError:
        pass
    args.evidence.write_text(json.dumps(evidence, indent=2))
    print(
        "Template, fresh context, explicit approvals, cached replay, stale-revision and cancellation checks passed.",
        flush=True,
    )


if __name__ == "__main__":
    main()
