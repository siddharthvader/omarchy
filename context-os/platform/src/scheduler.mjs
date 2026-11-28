import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
import {
  one,
  execution,
  all,
  run,
  now,
  json,
  parse,
  values,
  view,
  meta,
  capability,
  register,
  transaction,
  updateTask,
  commitView,
  saveArtifact,
} from "./database.mjs";
import { checkRows, validate, synthesize, insist } from "./program.mjs";

const bridgeKey =
  process.env.CONTEXT_BRIDGE_KEY ||
  (process.env.CREDENTIALS_DIRECTORY &&
    join(process.env.CREDENTIALS_DIRECTORY, "context-os.bridge-key"));
const hasMola = () =>
  Boolean(
    bridgeKey &&
    existsSync(bridgeKey) &&
    readFileSync(bridgeKey, "utf8").trim(),
  );
export const backend = () => (hasMola() ? "mola" : "qemu");
const revisionOK = (t) => meta(t.cid)?.revision === t.revision;
const current = (t, status) =>
  one("SELECT status FROM p_tasks WHERE id=?", t.id)?.status === status;
function validateResult(p, rows) {
  insist(Array.isArray(rows) && rows.length <= 200, "Invalid result size.");
  for (const row of rows) {
    insist(
      row &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        Object.keys(row).length === p.columns.length &&
        p.columns.every((k) => Object.hasOwn(row, k)),
      "Invalid worker columns.",
    );
    for (const v of Object.values(row))
      insist(
        v === null ||
          (["number", "string", "boolean"].includes(typeof v) &&
            String(v).length <= 1800),
        "Invalid worker value.",
      );
  }
}
export function readPhoto(cid, key) {
  const a = one(
    "SELECT body FROM p_artifacts WHERE cid=? AND (id=? OR id=(SELECT aid FROM p_media WHERE cid=? AND alias=?))",
    cid,
    key,
    cid,
    key,
  );
  insist(a, "The photo no longer belongs to this context.");
  return Buffer.from(a.body);
}
async function plan(t) {
  await transaction(()=>execution(t.id,"designing"));
  const rows = values(t.cid),
    fields = checkRows(rows);
  const previous = meta(t.cid).active;
  const p = await synthesize(
    t.intent,
    fields,
    previous && parse(t.params).launch !== true ? view(t.cid, previous).spec : null,
  );
  await transaction(() => {
    if (!current(t, "designing")) return;
    if (!revisionOK(t))
      return updateTask(
        t.id,
        "stale",
        "Records or view changed during generation.",
      );
    const parent = previous ? view(t.cid, previous).hash : null;
    const hash = register(t.cid, p, "Qwen2.5-3B-Instruct", parent);
    execution(t.id,"planned",{fields:scope(p),appTitle:p.title});
    if (parse(t.params).launch === true) {
      // A launch prompt authorizes one validated, read-only projection at this revision.
      // This path cannot authorize fitting or another tool kind.
      validate(p, fields);
      run("INSERT INTO p_grants VALUES(?,?,?,?,?,?)",
        t.id, t.cid, t.revision, hash, json(scope(p)), now());
      updateTask(t.id, "queued", "Owner requested one read-only app launch.", hash);
    } else {
      updateTask(t.id, "approval",
        "Review the generated operations and projected fields.", hash);
    }
  });
}
export function scope(p) {
  const cols = p.measure === "none" ? p.columns : [p.group, p.numeric];
  return [
    ...new Set([...cols, ...p.filters.map((f) => f.field)].filter(Boolean)),
  ];
}
async function project(t) {
  const rows = values(t.cid),
    p = validate(capability(t.cid, t.hash), checkRows(rows)),
    fields = scope(p);
  const input = rows.map((row) =>
    Object.fromEntries(
      fields.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]),
    ),
  );
  const kind = backend(),
    url =
      kind === "mola"
        ? process.env.CONTEXT_MOLA_URL || "http://127.0.0.1:8365"
        : process.env.CONTEXT_QEMU_URL || "http://127.0.0.1:8364";
  const headers = { "Content-Type": "application/json", Accept: "application/x-ndjson" };
  if (kind === "mola")
    headers.Authorization = "Bearer " + readFileSync(bridgeKey, "utf8").trim();
  const envelope = json({ id: t.id, program: p, rows: input });
  const expectedHash = createHash("sha256").update(envelope).digest("hex");
  await transaction(()=>execution(t.id,"starting",{backend:kind,fields}));
  const res = await fetch(url + "/project", {
    method: "POST",
    headers,
    body: envelope,
    signal: AbortSignal.timeout(300000),
  });
  insist(res.ok, "Worker provider returned " + res.status + ".");
  let result;
  if (res.headers.get("content-type")?.startsWith("application/x-ndjson")) {
    const decoder = new TextDecoder();
    let buffer="", total=0;
    for await (const chunk of res.body) {
      total+=chunk.length;
      insist(total<=2800000,"Worker response exceeded the size limit.");
      buffer+=decoder.decode(chunk,{stream:true});
      let end;
      while ((end=buffer.indexOf("\n"))>=0) {
        const line=buffer.slice(0,end); buffer=buffer.slice(end+1);
        if (!line.trim()) continue;
        const event=parse(line);
        if (event.phase==="failed") throw Error(event.error);
        if (event.phase==="complete") { result=event; continue; }
        insist(["booting","ready","computing","destroying","destroyed"].includes(event.phase),"Invalid sandbox event.");
        insist(event.backend===kind && typeof event.worker==="string" && event.worker.length<120,"Invalid sandbox identity.");
        await transaction(()=>execution(t.id,event.phase,{
          backend:kind,worker:event.worker,
          ...(event.resources?{resources:event.resources}:{}),
          ...(event.deletionVerified?{deletionVerified:true}:{})
        }));
      }
    }
    insist(result,"Worker did not report a completed result.");
  } else {
    result = await res.json();
    if (result.destroyed) await transaction(()=>execution(t.id,"destroyed",{backend:kind,worker:result.worker}));
  }
  insist(
    result.task === t.id &&
      result.requestSha256 === expectedHash &&
      result.backend === kind &&
      result.destroyed === true &&
      typeof result.worker === "string",
    "Worker cleanup was not confirmed.",
  );
  validateResult(p, result.rows);
  const proof = {
    backend: kind,
    worker: result.worker,
    destroyed: true,
    fields,
    sourceRevision: t.revision,
    inputSha256: result.inputSha256,
    resultSha256: createHash("sha256").update(json(result.rows)).digest("hex"),
  };
  await transaction(async () => {
    if (!current(t, "running")) return;
    if (!revisionOK(t))
      return updateTask(
        t.id,
        "stale",
        "A newer revision is active. The worker result was discarded.",
      );
    await commitView(t.cid, t.id, t.hash, p, result.rows, proof);
    execution(t.id,"saved",{rows:result.rows.length});
    updateTask(t.id, "done", "Saved the view and destroyed the worker.");
  });
}
async function fit(t) {
  const params = parse(t.params);
  const body = {
    person: readPhoto(t.cid, params.person).toString("base64"),
    garment: readPhoto(t.cid, params.garment).toString("base64"),
    photoType: params.photoType,
  };
  const endpoint = new URL("/fit", process.env.CONTEXT_FIT_URL || "http://127.0.0.1:8353");
  const payload = Buffer.from(json(body));
  const request = endpoint.protocol === "https:" ? httpsRequest : httpRequest;
  // A CPU fitting can take longer than fetch's five-minute response-header limit.
  const response = await new Promise((resolve, reject) => {
    const req = request(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": payload.length },
      signal: AbortSignal.timeout(1220000),
    }, resolve);
    req.on("error", reject);
    req.end(payload);
  });
  let size = 0;
  const chunks = [];
  for await (const chunk of response) {
    size += chunk.length;
    insist(size <= 2800000, "The fitting response exceeded its size limit.");
    chunks.push(chunk);
  }
  insist(response.statusCode === 200, "The image worker could not finish the fitting.");
  const data = Buffer.from(JSON.parse(Buffer.concat(chunks).toString()).image, "base64");
  insist(
    data.length > 12 &&
      data.length < 2000000 &&
      data.subarray(0, 4).toString() === "RIFF" &&
      data.subarray(8, 12).toString() === "WEBP",
    "Invalid fitting result.",
  );
  await transaction(() => {
    if (!current(t, "running")) return;
    const key = saveArtifact(t.cid, "image/webp", data, t.intent);
    updateTask(t.id, "done", "FASHN VTON v1.5 · artifact " + key);
  });
}
const inflight = new Set();
export function recover() {
  run(
    "UPDATE p_tasks SET status='requested',updated=? WHERE status='designing'",
    now(),
  );
  run(
    "UPDATE p_tasks SET status='queued',updated=? WHERE status='running'",
    now(),
  );
}
export async function tick() {
  if (inflight.size >= 2) return;
  const t = await transaction(() => {
    const candidates = all(
      "SELECT * FROM p_tasks WHERE status IN ('requested','queued') ORDER BY created LIMIT 6",
    );
    const next = candidates.find(
      (q) =>
        !inflight.has(q.id) &&
        !(
          q.kind === "fit" &&
          one("SELECT id FROM p_tasks WHERE kind='fit' AND status='running'")
        ),
    );
    if (!next) return;
    if (!revisionOK(next) && next.kind !== "fit") {
      updateTask(
        next.id,
        "stale",
        "Reopen the request against the current records.",
      );
      return;
    }
    updateTask(next.id, next.status === "requested" ? "designing" : "running");
    inflight.add(next.id);
    return next;
  });
  if (!t) return;
  const fn = t.status === "requested" ? plan : t.kind === "fit" ? fit : project;
  try {
    await fn(t);
  } catch (e) {
    await transaction(() => {
      if (current(t, "running") || current(t, "designing")) {
        execution(t.id,"failed");
        updateTask(t.id, "failed", String(e.message).slice(0, 240));
      }
    });
  } finally {
    inflight.delete(t.id);
    setImmediate(() => void tick());
  }
}
