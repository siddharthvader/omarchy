import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  changes,
  execution,
  view,
  contexts,
  yes,
  meta,
  values,
  records,
  bump,
  appendRows,
  task,
  register,
  capability,
  detail,
  restore,
  transaction,
  run,
  one,
  all,
  id,
  json,
  parse,
  migrate,
  saveArtifact,
  updateTask,
} from "./database.mjs";
import { discover, readRoute } from "./discovery.mjs";
import { insist, checkRows, validate, documentFor } from "./program.mjs";
import { tick, recover, readPhoto, backend, scope } from "./scheduler.mjs";

import {
  examples,
  importExample,
  availableTools,
  enableTool,
  enabledTool,
} from "./catalog.mjs";

const base = dirname(fileURLToPath(import.meta.url)),
  port = Number(process.env.CONTEXT_PORT || 8271);
const text = (v, n) => {
  insist(
    typeof v === "string" && v.trim().length > 0 && v.length <= n,
    "Enter text up to " + n + " characters.",
  );
  return v.trim();
};
const assertContext = (cid) => insist(meta(cid), "Context is unavailable.");
async function bodyOf(req) {
  insist(
    req.headers["content-type"]?.split(";")[0] === "application/json",
    "Use a JSON request.",
  );
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    insist(size <= 3000000, "Request is too large.");
    parts.push(part);
  }
  return parse(Buffer.concat(parts).toString() || "{}");
}
const immutable = (c) =>
  insist(c.type !== "crystallized", "Open a new run from this template.");
async function action(cid, op, b) {
  const c = await contexts.get(cid);
  insist(c, "Context is unavailable.");
  if (op === "instantiate") {
    const inputs = c.template?.inputs || [];
    const bindings = Object.fromEntries(
      inputs.map((i) => [i.name, text(b.values?.[i.name], 120)]),
    );
    const next = yes(
      await contexts.instantiate(cid, {
        name: text(b.name, 120),
        type: "persistent",
        values: {
          ...bindings,
          objective: "Use this workflow with fresh records.",
        },
      }),
    );
    for (const cap of all(
      "SELECT hash FROM p_caps WHERE cid=? AND kind='projection'",
      cid,
    ))
      register(
        next.id,
        {
          ...capability(cid, cap.hash),
          filters: inputs.map((i) => ({
            field: i.label,
            value: bindings[i.name],
          })),
        },
        "cached",
      );
    return { id: next.id };
  }
  immutable(c);
  if (b.revision !== undefined)
    insist(
      b.revision === meta(cid).revision,
      "The context changed. Refresh before editing.",
    );
  if (op === "records") {
    appendRows(cid, b.rows);
    return {};
  }
  if (op === "edit") {
    const row = one(
      "SELECT body FROM p_records WHERE id=? AND cid=?",
      b.id,
      cid,
    );
    insist(row, "Unknown record.");
    checkRows(records(cid).map((r) => (r.id === b.id ? b.values : r.values)));
    run(
      "UPDATE p_records SET body=? WHERE cid=? AND id=?",
      json(b.values),
      cid,
      b.id,
    );
    bump(cid);
    return {};
  }
  if (op === "request" || op === "launch") {
    insist(values(cid).length > 0, "Add records before asking for a view.");
    const intent = text(b.intent, 700);
    yes(await contexts.submitIntention(cid, intent));
    return { id: task(cid, "projection", "requested", intent, { launch: op === "launch" }) };
  }
  if (op === "reuse") {
    validate(capability(cid, b.hash), checkRows(values(cid)));
    return {
      id: task(
        cid,
        "projection",
        "approval",
        "Run saved capability",
        {},
        b.hash,
      ),
    };
  }
  if (op === "decide") {
    const t = one("SELECT * FROM p_tasks WHERE id=? AND cid=?", b.id, cid);
    insist(t, "Unknown task.");
    if (b.decision === "cancel") {
      insist(
        ["approval", "requested", "designing", "queued", "running"].includes(
          t.status,
        ),
        "Task is already closed.",
      );
      updateTask(
        t.id,
        "cancelled",
        "Cancelled by the owner. Pending results are discarded.",
      );
      return {};
    }
    insist(
      b.decision === "allow" && t.status === "approval",
      "This request is no longer awaiting approval.",
    );
    if (t.kind === "projection") {
      insist(t.revision === meta(cid).revision, "This approval has expired.");
      validate(capability(cid, t.hash), checkRows(values(cid)));
    }
    const fields =
      t.kind === "projection"
        ? scope(capability(cid, t.hash))
        : ["person", "garment"];
    run(
      "INSERT INTO p_grants VALUES(?,?,?,?,?,?)",
      t.id,
      cid,
      t.revision,
      t.hash,
      json(fields),
      Date.now(),
    );
    updateTask(t.id, "queued", "Owner approved this task for one execution.");
    return {};
  }
  if (op === "restore") {
    await restore(cid, b.id);
    return {};
  }
  if (op === "template") {
    const v = meta(cid).active,
      current =
        v && one("SELECT hash FROM p_views WHERE id=? AND cid=?", v, cid);
    insist(
      current?.hash,
      "Generate and run a capability before saving a template.",
    );
    const name = text(b.name, 120),
      p = capability(cid, current.hash);
    // Titles, predicates and their values can contain private source data. Export structure only.
    const clean = { ...p, title: name, filters: [] };
    const inputs = p.filters.map((f, i) => ({
      name: "filter_" + i,
      label: f.field,
      type: "text",
      required: true,
    }));
    const result = yes(
      await contexts.crystallize(cid, {
        name,
        instructions: "Add matching records and run the saved capability.",
        inputs,
      }),
    );
    const template = result.context;
    const sanitized = {
      ...template,
      name,
      objective: "Apply a saved transform to fresh records.",
      uiSpecification: null,
      memory: [],
      events: [],
      parentContextId: null,
      permissions: [],
      template: {
        ...template.template,
        instructions: "Add matching records and run the saved capability.",
        inputs,
        permissionDefaults: {},
      },
    };
    run("UPDATE p_contexts SET doc=? WHERE id=?", json(sanitized), template.id);
    await contexts.get(template.id);
    register(template.id, clean, "cached");
    return { id: template.id };
  }
  if (op === "enabletool") return { hash: enableTool(cid, b.id) };
  if (op === "photo") {
    const key = text(b.label, 80),
      bytes = Buffer.from(text(b.data, 2700000), "base64");
    insist(
      bytes.length >= 24 &&
        bytes.length <= 2000000 &&
        bytes[0] === 255 &&
        bytes[1] === 216 &&
        bytes[2] === 255,
      "Use a JPEG photo under 2 MB.",
    );
    return { id: saveArtifact(cid, "image/jpeg", bytes, key) };
  }
  if (op === "fit") {
    const label = text(b.label, 80);
    insist(["model", "flat-lay"].includes(b.photoType), "Unknown photo type.");
    for (const k of [b.person, b.garment]) readPhoto(cid, text(k, 80));
    const hash = enabledTool(cid, op);
    return {
      id: task(
        cid,
        "fit",
        "approval",
        label,
        { person: b.person, garment: b.garment, photoType: b.photoType },
        hash,
      ),
    };
  }
  throw Error("Unknown context action.");
}
await transaction(async () => {
  await migrate();
  recover();
});
setInterval(
  () => void tick().catch((e) => console.error("scheduler", e.message)),
  500,
);
const server = createServer(async (req, res) => {
  const send = (code, data, mime = "application/json") => {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(json(data));
    res.writeHead(code, {
      "Content-Type": mime,
      "Content-Length": raw.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    });
    res.end(raw);
  };
  try {
    const host = req.headers.host || "";
    insist(
      /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host),
      "Use the local Context OS desktop.",
    );
    if (req.headers.origin)
      insist(
        req.headers.origin === "http://" + host,
        "The request must come from this desktop.",
      );
    const path = new URL(req.url, "http://" + host).pathname;
    if (req.method === "GET") {
      if (path === "/api/events") {
        res.writeHead(200, {"Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive"});
        const notify = () => res.write("data: changed\n\n");
        notify();
        changes.on("change", notify);
        const keepAlive = setInterval(() => res.write(": alive\n\n"), 25000);
        req.on("close", () => { changes.off("change", notify); clearInterval(keepAlive); });
        return;
      }
      const app = /^\/api\/contexts\/(ctx_[a-f0-9]{32})\/apps\/([a-f0-9]{16})$/.exec(path);
      if (app) {
        const d = await transaction(() => detail(app[1]));
        const cap = d.capabilities.find(c => c.hash === app[2]);
        insist(cap, "This app is unavailable in this context.");
        const saved = one("SELECT id FROM p_views WHERE cid=? AND hash=? ORDER BY rowid DESC LIMIT 1", app[1], app[2]);
        const snapshot = saved ? view(app[1], saved.id) : null;
        return send(200, { ...d, app: cap, view: snapshot, uiSpecification: snapshot ? documentFor(d.context, snapshot.spec, snapshot.rows) : null });
      }

      if (path === "/api/tools") return send(200, availableTools());
      if (path === "/api/examples") return send(200, examples());
      if (path === "/api/health")
        return send(200, { version: "0.3.0", backend: backend() });
      if (path === "/api/contexts")
        return send(
          200,
          (await contexts.list()).map((c) => ({
            id: c.id,
            name: c.name,
            type: c.type,
            status: c.status,
          })),
        );
      const art =
        /^\/api\/contexts\/(ctx_[a-f0-9]{32})\/media\/([a-z0-9-]+)$/.exec(path);
      if (art) {
        assertContext(art[1]);
        const item = one(
          "SELECT body,mime FROM p_artifacts WHERE cid=? AND (id=? OR id=(SELECT aid FROM p_media WHERE cid=? AND alias=?))",
          art[1],
          art[2],
          art[1],
          art[2],
        );
        return item
          ? send(200, Buffer.from(item.body), item.mime)
          : send(404, {});
      }
      const m = /^\/api\/contexts\/(ctx_[a-f0-9]{32})$/.exec(path);
      if (m) return send(200, await transaction(() => detail(m[1])));
      const files = {
        "/": ["index.html", "text/html; charset=utf-8"],
        "/main.js": ["main.js", "text/javascript"],
        "/style.css": ["style.css", "text/css"],
      };
      if (Object.hasOwn(files, path)) {
        const [file, mime] = files[path];
        return send(200, readFileSync(join(base, "ui", file)), mime);
      }
    }
    if (req.method === "POST") {
      const b = await bodyOf(req);
      if (path === "/api/discover")
        return send(200, await discover(text(b.intent,700)));
      if (path === "/api/open") {
        const result = await transaction(async () => {
          const {route,source,task:existing} = readRoute(b.route,b.context);
          if (existing) {
            const original = one("SELECT cid FROM p_tasks WHERE id=?",existing);
            insist(original?.cid===source.id,"This search was already opened with another source.");
            return {context:source.id,task:existing,source,reason:route.reason};
          }
          insist(meta(source.id)?.revision===source.revision,"The source changed. Submit the prompt again.");
          const opened = await action(source.id,"launch",{intent:route.intent,revision:source.revision});
          run("UPDATE p_routes SET task=? WHERE id=?",opened.id,route.id);
          execution(opened.id,"matched",{source:{id:source.id,name:source.name,records:source.records},reason:route.reason});
          return {context:source.id,task:opened.id,source,reason:route.reason};
        });
        return send(200,result);
      }
      if (path === "/api/contexts")
        return send(
          201,
          await transaction(async () => {
            const c = yes(
              await contexts.create({
                name: text(b.name, 120),
                type: "persistent",
                objective: "",
              }),
            );
            if (b.sample) importExample(c.id, b.sample);
            else if (b.rows?.length) appendRows(c.id, b.rows);
            return { id: c.id };
          }),
        );
      const m = /^\/api\/contexts\/(ctx_[a-f0-9]{32})\/([a-z]+)$/.exec(path);
      if (m) return send(200, await transaction(() => action(m[1], m[2], b)));
    }
    send(404, { error: "Unavailable." });
  } catch (e) {
    send(400, { error: String(e.message).slice(0, 240) });
  }
});
server.listen(port, "127.0.0.1", () =>
  console.log("Context OS 0.3 ready on loopback " + port),
);
