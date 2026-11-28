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
    parser.add_argument("--prompt", action="store_true", help="Check direct read-only app launches")
    parser.add_argument("--discovery", action="store_true", help="Check global routing and transient VM receipts")
    args = parser.parse_args()

    def call(path, body=None):
        req = urllib.request.Request(
            args.url + "/api/" + path,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            raise ValueError(e.read().decode()) from e

    def wait(cid, key, desired, forbidden=()):
        deadline = time.monotonic() + 330
        while time.monotonic() < deadline:
            data = call("contexts/" + cid)
            job = next(j for j in data["tasks"] if j["id"] == key)
            if job["status"] in forbidden:
                raise AssertionError(job)
            if job["status"] == desired:
                return data
            if job["status"] in ("stale", "failed", "cancelled"):
                raise AssertionError(job)
            time.sleep(1)
        raise TimeoutError(key)

    def decide(cid, key, action="allow"):
        return call("contexts/" + cid + "/decide", {"id": key, "decision": action})

    if args.discovery:
        stamp = str(int(time.time()))
        client = "Atlas"+stamp
        source = [{"client":client,"amount":35,"state":"overdue"},{"client":client,"amount":7,"state":"paid"}]
        cid = call("contexts", {"name":"Atlas invoices "+stamp,"rows":source})["id"]
        other = call("contexts", {"name":"Orion invoices "+stamp,"rows":[{"client":"Orion","amount":90,"state":"overdue"}]})["id"]
        route = call("discover", {"intent":"Sum the overdue amounts for "+client+"."})
        assert route["status"]=="match" and route["candidates"][0]["id"]==cid, route
        print("Semantic discovery matched the right invoice source",flush=True)
        try:
            call("open", {"route":route["id"],"context":other})
        except ValueError as error:
            assert "Choose a source" in str(error)
        else:
            raise AssertionError("Route accepted an unrelated source")
        launched = call("open", {"route":route["id"],"context":cid})
        duplicate = call("open", {"route":route["id"],"context":cid})
        assert duplicate["task"]==launched["task"]
        result = wait(cid, launched["task"], "done", forbidden=("approval",))
        assert [r["total"] for r in result["view"]["rows"]]==[35], result["view"]
        assert [r["values"] for r in result["records"]]==source
        receipt = next(e for e in result["executions"] if e["task"]==launched["task"])
        phases = [e["phase"] for e in receipt["events"]]
        required = ["matched","designing","planned","starting","booting","destroyed","saved"]
        assert all(p in phases for p in required) and [phases.index(p) for p in required]==sorted(phases.index(p) for p in required), receipt
        assert receipt["deletionVerified"] and receipt["worker"]==result["view"]["proof"]["worker"]
        if receipt["backend"]=="mola":
            assert all(p in phases for p in ("ready","computing","destroying"))
        saved = call("contexts/"+cid+"/apps/"+result["view"]["hash"])
        assert saved["view"]["rows"]==result["view"]["rows"] and saved["executions"][0]["deletionVerified"]
        ambiguous = call("discover", {"intent":"Show invoices as a table."})
        assert ambiguous["status"]=="choose" and {cid,other}.issubset({c["id"] for c in ambiguous["candidates"]}), ambiguous
        missing = call("discover", {"intent":"Show unread emails from my inbox."})
        assert missing["status"]=="missing" and not missing["candidates"], missing
        stale = call("discover", {"intent":"Show all records in Atlas invoices "+stamp+"."})
        current = call("contexts/"+cid)
        row = current["records"][0]
        call("contexts/"+cid+"/edit", {"id":row["id"],"revision":current["revision"],"values":{**row["values"],"amount":36}})
        try:
            call("open", {"route":stale["id"],"context":cid})
        except ValueError as error:
            assert "source changed" in str(error)
        else:
            raise AssertionError("Stale discovery was accepted")
        args.evidence.write_text(json.dumps({"route":route,"receipt":receipt,"rows":result["view"]["rows"],
            "unrelatedSourceRejected":True,"oneTaskPerRoute":True,"staleSourceRejected":True,
            "appSurvivesWorker":True,"ambiguous":ambiguous,"missing":missing},indent=2))
        print("Global discovery and sandbox lifecycle checks passed",flush=True)
        return

    if args.prompt:
        source = [{"team":"Design","hours":4},{"team":"Design","hours":3},{"team":"Print","hours":2}]
        cid = call("contexts", {"name":"Prompt launch verification","rows":source})["id"]
        intent = "Sum hours by team. Show team and total in a table sorted by total descending."
        reviewed = call("contexts/"+cid+"/request", {"intent":intent})["id"]
        pending = wait(cid, reviewed, "approval")
        assert not pending["grants"] and pending["view"] is None
        decide(cid, reviewed, "cancel")
        revision = call("contexts/"+cid)["revision"]
        launched = call("contexts/"+cid+"/launch", {"intent":intent,"revision":revision})["id"]
        result = wait(cid, launched, "done", forbidden=("approval",))
        assert result["view"]["rows"] == [{"team":"Design","total":7},{"team":"Print","total":2}]
        assert [r["values"] for r in result["records"]] == source
        assert result["view"]["proof"]["destroyed"]
        assert len(result["grants"]) == 1 and result["grants"][0]["task"] == launched
        assert set(result["grants"][0]["scope"]) == {"team","hours"}
        try:
            call("contexts/"+cid+"/launch", {"intent":intent,"revision":revision})
        except ValueError as error:
            assert "context changed" in str(error)
        else:
            raise AssertionError("Stale revision was accepted")
        filtered = call("contexts/"+cid+"/launch", {"intent":"Show only the Design team records in a table."})["id"]
        only_design = wait(cid, filtered, "done", forbidden=("approval",))
        assert len(only_design["view"]["rows"]) == 2
        unfiltered = call("contexts/"+cid+"/launch", {"intent":"Show all records in a table."})["id"]
        all_rows = wait(cid, unfiltered, "done", forbidden=("approval",))
        assert len(all_rows["view"]["rows"]) == len(source)
        assert all_rows["view"]["spec"]["filters"] == []
        args.evidence.write_text(json.dumps({
            "newAppDoesNotInheritFilters":True,
            "context":cid,"manualRequestRequiresApproval":True,
            "promptLaunchedWithoutApprovalClick":True,"oneScopedGrant":result["grants"][0],
            "rows":result["view"]["rows"],"sourceUnchanged":True,
            "worker":result["view"]["proof"],"staleRevisionRejected":True
        },indent=2))
        print("Prompt launch checks passed",flush=True)
        return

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
