import { EventEmitter } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ContextService } from "sairi-service";
import { validateContext } from "@sairios/context-schema";
import {
  publishApp,
  getApp,
  recordLaunch,
} from "./llm/src/kernel/registry/store.js";
import { checkRows, documentFor, insist, plain, validate } from "./program.mjs";

export const changes = new EventEmitter();
changes.setMaxListeners(100);

const dir = process.env.CONTEXT_DATA || "/var/lib/context-os";
mkdirSync(dir, { recursive: true, mode: 0o700 });
export const db = new DatabaseSync(join(dir, "contexts.sqlite"));
db.exec(
  "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
);
db.exec(
  [
    "CREATE TABLE IF NOT EXISTS p_routes(id TEXT PRIMARY KEY,body TEXT NOT NULL,task TEXT)",
    "CREATE TABLE IF NOT EXISTS p_execution(task TEXT PRIMARY KEY,cid TEXT NOT NULL,body TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS p_contexts(id TEXT PRIMARY KEY,doc TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,active TEXT)",
    "CREATE TABLE IF NOT EXISTS p_records(id INTEGER PRIMARY KEY,cid TEXT NOT NULL REFERENCES p_contexts(id),body TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS p_record_owner ON p_records(cid,id)",
    "CREATE TABLE IF NOT EXISTS p_caps(cid TEXT REFERENCES p_contexts(id),hash TEXT NOT NULL,digest TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(cid,hash))",
    "CREATE TABLE IF NOT EXISTS p_tasks(id TEXT PRIMARY KEY,cid TEXT REFERENCES p_contexts(id),kind TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,intent TEXT NOT NULL,params TEXT NOT NULL,hash TEXT,detail TEXT NOT NULL DEFAULT '',created INTEGER NOT NULL,updated INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS p_grants(task TEXT PRIMARY KEY REFERENCES p_tasks(id),cid TEXT REFERENCES p_contexts(id),revision INTEGER NOT NULL,hash TEXT,scope TEXT NOT NULL,approved INTEGER NOT NULL)",
    "CREATE TABLE IF NOT EXISTS p_views(id TEXT PRIMARY KEY,cid TEXT REFERENCES p_contexts(id),parent TEXT,task TEXT,hash TEXT,spec TEXT NOT NULL,rows TEXT NOT NULL,proof TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS p_artifacts(id TEXT PRIMARY KEY,cid TEXT REFERENCES p_contexts(id),mime TEXT NOT NULL,body BLOB NOT NULL,label TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS p_media(cid TEXT REFERENCES p_contexts(id),alias TEXT,aid TEXT REFERENCES p_artifacts(id),PRIMARY KEY(cid,alias))",
    "CREATE TABLE IF NOT EXISTS p_legacy(old TEXT PRIMARY KEY,cid TEXT REFERENCES p_contexts(id))",
  ].join(";"),
);
export const id = () => randomUUID().replaceAll("-", "");
export const now = () => Date.now();
export const parse = JSON.parse;
export const json = JSON.stringify;
export const all = (sql, ...args) => db.prepare(sql).all(...args);
export const one = (sql, ...args) => db.prepare(sql).get(...args);
export const run = (sql, ...args) => db.prepare(sql).run(...args);
const decoded = (row) => {
  if (!row) return undefined;
  const result = validateContext(parse(row.doc));
  insist(result.ok, "A stored context failed validation.");
  return result.value;
};
export const contexts = new ContextService({
  store: {
    driver: "sqlite",
    get: (key) => decoded(one("SELECT doc FROM p_contexts WHERE id=?", key)),
    list: () => all("SELECT doc FROM p_contexts ORDER BY rowid").map(decoded),
    put: (c) =>
      run(
        "INSERT INTO p_contexts(id,doc) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc",
        c.id,
        json(c),
      ),
  },
});
export const yes = (result) => {
  insist(result.ok, result.error?.message || "Context update failed.");
  return result.value;
};
export const meta = (cid) =>
  one("SELECT id,revision,active FROM p_contexts WHERE id=?", cid);
export const records = (cid) =>
  all("SELECT id,body FROM p_records WHERE cid=? ORDER BY id", cid).map(
    (r) => ({ id: r.id, values: parse(r.body) }),
  );
export const values = (cid) => records(cid).map((r) => r.values);
export const bump = (cid) =>
  run("UPDATE p_contexts SET revision=revision+1 WHERE id=?", cid);
export function appendRows(cid, newRows) {
  insist(
    Array.isArray(newRows) && newRows.length > 0,
    "Enter at least one record.",
  );
  checkRows([...values(cid), ...newRows]);
  for (const row of newRows)
    run("INSERT INTO p_records(cid,body) VALUES(?,?)", cid, json(row));
  bump(cid);
}
export function capability(cid, hash, kind = "projection") {
  const tag = one(
    "SELECT digest FROM p_caps WHERE cid=? AND hash=? AND kind=?",
    cid,
    hash,
    kind,
  );
  const app = tag && getApp(hash);
  insist(
    app && createHash("sha256").update(app.code).digest("hex") === tag.digest,
    "This capability is unavailable in this context.",
  );
  return parse(app.code);
}
export function register(cid, program, model, parentHash, kind = "projection") {
  const code = json(program),
    digest = createHash("sha256").update(code).digest("hex");
  const entry = publishApp({
    prompt: "Context " + kind,
    code,
    type: "context-data-program",
    capabilities: ["context.read-projection"],
    model,
    provider: model === "Qwen2.5-3B-Instruct" ? "local" : "system",
    parentHash,
    manifest: { name: program.title || "Photo fitting" },
  });
  insist(
    getApp(entry.hash)?.code === code,
    "Capability content hash collision.",
  );
  run(
    "INSERT OR IGNORE INTO p_caps VALUES(?,?,?,?)",
    cid,
    entry.hash,
    digest,
    kind,
  );
  return entry.hash;
}
export function view(cid, key) {
  const row = one("SELECT * FROM p_views WHERE cid=? AND id=?", cid, key);
  return (
    row && {
      ...row,
      spec: parse(row.spec),
      rows: parse(row.rows),
      proof: parse(row.proof),
    }
  );
}
export async function commitView(cid, task, hash, p, rows, proof) {
  const ctx = await contexts.get(cid),
    old = meta(cid).active,
    key = id();
  yes(await contexts.setUiSpecification(cid, documentFor(ctx, p, rows)));
  run(
    "INSERT INTO p_views VALUES(?,?,?,?,?,?,?,?)",
    key,
    cid,
    old,
    task,
    hash,
    json(p),
    json(rows),
    json(proof),
  );
  run(
    "UPDATE p_contexts SET active=?,revision=revision+1 WHERE id=?",
    key,
    cid,
  );
  if (hash) recordLaunch(hash);
  return key;
}
export async function restore(cid, key) {
  const v = view(cid, key);
  insist(v, "The selected view is unavailable.");
  const c = await contexts.get(cid);
  yes(await contexts.setUiSpecification(cid, documentFor(c, v.spec, v.rows)));
  run(
    "UPDATE p_contexts SET active=?,revision=revision+1 WHERE id=?",
    key,
    cid,
  );
}
export function task(cid, kind, status, intent, params = {}, hash = null) {
  const key = id(),
    stamp = now();
  run(
    "INSERT INTO p_tasks(id,cid,kind,status,revision,intent,params,hash,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)",
    key,
    cid,
    kind,
    status,
    meta(cid).revision,
    intent,
    json(params),
    hash,
    stamp,
    stamp,
  );
  return key;
}
export function updateTask(key, status, detail = "", hash = null) {
  run(
    "UPDATE p_tasks SET status=?,detail=?,hash=coalesce(?,hash),updated=? WHERE id=?",
    status,
    detail,
    hash,
    now(),
    key,
  );
}
export function execution(taskId, phase, data = {}) {
  const owner = one("SELECT cid FROM p_tasks WHERE id=?",taskId);
  if (!owner) return;
  const previous = one("SELECT body FROM p_execution WHERE task=?",taskId);
  const current = previous ? parse(previous.body) : {task:taskId,events:[]};
  const at = now();
  const events = [...current.events, {phase,at}].slice(-20);
  const next = {...current,...data,phase,events,updated:at};
  run("INSERT INTO p_execution VALUES(?,?,?) ON CONFLICT(task) DO UPDATE SET body=excluded.body",
    taskId,owner.cid,json(next));
  return next;
}
export async function detail(cid) {
  const c = await contexts.get(cid);
  insist(c, "Context is unavailable.");
  const m = meta(cid);
  return {
    context: c,
    revision: m.revision,
    records: records(cid),
    view: m.active ? view(cid, m.active) : null,
    history: all(
      "SELECT id,task,hash FROM p_views WHERE cid=? ORDER BY rowid DESC LIMIT 40",
      cid,
    ),
    capabilities: all("SELECT hash,kind FROM p_caps WHERE cid=?", cid).map(
      (x) => ({ ...x, program: capability(cid, x.hash, x.kind) }),
    ),
    tasks: all(
      "SELECT id,kind,status,revision,intent,hash,detail,created,updated FROM p_tasks WHERE cid=? ORDER BY created DESC LIMIT 40",
      cid,
    ),
    grants: all(
      "SELECT task,revision,hash,scope,approved FROM p_grants WHERE cid=? ORDER BY approved DESC LIMIT 40",
      cid,
    ).map((g) => ({ ...g, scope: parse(g.scope) })),
    executions: all("SELECT body FROM p_execution WHERE cid=? ORDER BY rowid DESC LIMIT 40",cid).map(r=>parse(r.body)),
    artifacts: all(
      "SELECT a.id,a.label,m.alias FROM p_artifacts a LEFT JOIN p_media m ON m.aid=a.id AND m.cid=a.cid WHERE a.cid=?",
      cid,
    ),
  };
}
// Each operation runs to completion before the next begins. Network work stays outside this queue.
let tail = Promise.resolve();
export function transaction(fn) {
  const work = tail.then(async () => {
    const before = one("SELECT total_changes() AS n").n;
    db.exec("BEGIN IMMEDIATE");
    try {
      const v = await fn();
      db.exec("COMMIT");
      if (one("SELECT total_changes() AS n").n !== before) changes.emit("change");
      return v;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  });
  tail = work.catch(() => {});
  return work;
}
export function saveArtifact(cid, mime, bytes, label) {
  const key = id();
  run(
    "INSERT INTO p_artifacts VALUES(?,?,?,?,?)",
    key,
    cid,
    mime,
    bytes,
    label,
  );
  return key;
}
export async function migrate() {
  if (
    !one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contexts'")
  )
    return;
  for (const old of all(
    "SELECT * FROM contexts WHERE id NOT IN (SELECT old FROM p_legacy)",
  )) {
    const c = yes(
        await contexts.create({
          name: old.title,
          type: "persistent",
          objective: "",
        }),
      ),
      cid = c.id;
    run("INSERT INTO p_legacy VALUES(?,?)", old.id, cid);
    const pins = new Set(
      all("SELECT jacket FROM pins WHERE context_id=?", old.id).map(
        (x) => x.jacket,
      ),
    );
    const source = all(
      "SELECT jacket,shoe,id FROM records WHERE context_id=?",
      old.id,
    ).map((r) => ({
      jacket: r.jacket,
      shoes: r.shoe,
      asset: r.id,
      pinned: pins.has(r.jacket),
      favorite: r.id === old.favorite,
    }));
    if (one("SELECT 1 FROM sqlite_master WHERE name='notes'"))
      source.push(
        ...all("SELECT title,body FROM notes WHERE context_id=?", old.id),
      );
    if (source.length) appendRows(cid, source);
    const { importPhoto, availableTools, enableTool } =
      await import("./catalog.mjs");
    if (
      source.some((r) => r.asset) &&
      availableTools().some((t) => t.id === "photo.fit")
    )
      enableTool(cid, "photo.fit");
    for (const row of source.filter((r) => r.asset))
      importPhoto(cid, row.asset, row.asset + ".webp");
    if (one("SELECT 1 FROM sqlite_master WHERE name='fittings'")) {
      for (const fit of all(
        "SELECT * FROM fittings WHERE context_id=?",
        old.id,
      )) {
        for (const key of ["person", "garment", "result"])
          if (fit[key])
            saveArtifact(
              cid,
              Buffer.from(fit[key]).subarray(0, 4).toString() === "RIFF"
                ? "image/webp"
                : "image/jpeg",
              fit[key],
              fit.label + " · " + key,
            );
      }
    }
    if (source.length && old.view_id) {
      const fields = checkRows(source),
        p = plain(fields, old.title);
      const v = one(
        "SELECT items,spec FROM views WHERE id=? AND context_id=?",
        old.view_id,
        old.id,
      );
      let result = source;
      if (v) {
        const names = parse(v.items);
        if (source[0].asset)
          result = names
            .map((name) => source.find((r) => r.asset === name))
            .filter(Boolean);
        if (
          parse(v.spec).layout === "gallery" ||
          parse(v.spec).layout === "matrix"
        )
          p.display = "gallery";
      }
      await commitView(cid, null, null, p, result, {
        backend: "import",
        legacyView: old.view_id,
      });
    }
  }
}
