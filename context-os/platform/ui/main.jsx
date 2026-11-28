import { ContextApp } from "./context-app.jsx";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { SairiUIRenderer } from "sairi-renderer";

async function api(path, body) {
  const res = await fetch(
    "/api/" + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await res.json();
  if (!res.ok)
    throw Error(data.error || "The desktop could not complete the request.");
  return data;
}
const display = (value) =>
  typeof value === "boolean" ? (value ? "Yes" : "No") : String(value ?? "—");
const seconds = (time) =>
  new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const newest = (a, b) => b.created - a.created;
function App() {
  const [list, setList] = useState([]),
    [cid, select] = useState(location.hash.slice(1)),
    [data, setData] = useState(null),
    [error, fail] = useState(""),
    [intent, setIntent] = useState(""),
    [tab, setTab] = useState("Workspace"),
    [dialog, setDialog] = useState(null),
    [busy, setBusy] = useState(false);
  const requestSequence = useRef(0),
    appliedSequence = useRef(0),
    mutating = useRef(false);
  const [name, setName] = useState(""),
    [input, setInput] = useState(""),
    [edit, setEdit] = useState(null),
    [provider, setProvider] = useState("");
  const [tools, setTools] = useState([]);
  const [examples, setExamples] = useState([]),
    [sample, setSample] = useState(null);
  async function readContext(key) {
    if (!key) return;
    const seq = ++requestSequence.current;
    const next = await api("contexts/" + key);
    if (location.hash.slice(1) === key && seq > appliedSequence.current) {
      appliedSequence.current = seq;
      setData(next);
    }
  }
  const loadList = () => api("contexts").then(setList);
  useEffect(() => {
    loadList().catch((e) => fail(e.message));
    api("tools")
      .then(setTools)
      .catch((e) => fail(e.message));
    api("examples")
      .then(setExamples)
      .catch((e) => fail(e.message));
    api("health").then((x) => setProvider(x.backend));
    const change = () => select(location.hash.slice(1));
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, []);
  useEffect(() => {
    let live = true;
    setData(null);
    setIntent("");
    setDialog(null);
    fail("");
    setTab("Workspace");
    if (!cid) return;
    const refresh = () =>
      readContext(cid).catch((e) => {
        if (live) fail(e.message);
      });
    refresh();
    const timer = setInterval(() => {
      if (!mutating.current) refresh();
    }, 1200);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [cid]);
  function go(key) {
    location.hash = key || "";
    select(key || "");
    setDialog(null);
  }
  function open(type) {
    setDialog(type);
    setInput("");
    setName("");
    setEdit(null);
    fail("");
  }
  async function doIt(fn) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true);
    fail("");
    try {
      await fn();
      await Promise.all([loadList(), readContext(location.hash.slice(1))]);
    } catch (e) {
      fail(e.message);
    } finally {
      mutating.current = false;
      setBusy(false);
    }
  }
  const act = (op, body) => api("contexts/" + cid + "/" + op, body);
  async function submitDialog(e) {
    e.preventDefault();
    const formValues = Object.fromEntries(new FormData(e.currentTarget));
    await doIt(async () => {
      if (dialog === "new" || dialog === "sample") {
        const c = await api("contexts", {
          name: name.trim() || (dialog === "sample" ? sample.name : ""),
          sample: dialog === "sample" ? sample.id : undefined,
        });
        go(c.id);
      }
      if (dialog === "records") {
        const rows = JSON.parse(input);
        if (edit !== null)
          await act("edit", {
            id: edit,
            values: rows,
            revision: data.revision,
          });
        else
          await act("records", {
            rows: Array.isArray(rows) ? rows : [rows],
            revision: data.revision,
          });
        setDialog(null);
      }
      if (dialog === "template" || dialog === "instantiate") {
        const r = await act(dialog, { name, values: formValues });
        go(r.id);
      }
    });
  }
  const c = data?.context,
    isTemplate = c?.type === "crystallized",
    jobs = (data?.tasks || []).slice().sort(newest),
    assets = data?.artifacts || [];
  const hasTool = (t) =>
    data?.capabilities.some((x) => x.program?.operator === t.id);
  const photos = [
    ...new Set(
      (data?.records || []).map((r) => r.values.asset).filter(Boolean),
    ),
    ...assets.map((a) => a.alias || a.id),
  ];
  const media = (key) =>
    "/api/contexts/" + cid + "/media/" + encodeURIComponent(key);
  function appbar() {
    return (
      <header>
        <button className="wordmark" onClick={() => go("")}>
          Context <i>OS</i>
        </button>
        <span className="divider">/</span>
        <span>{c?.name || "Contexts"}</span>
        <small className="provider">
          {provider === "mola" ? "Mola worker" : "Local VM worker"}
        </small>
      </header>
    );
  }
  function recordTable() {
    const rs = data.records,
      fields = [...new Set(rs.flatMap((r) => Object.keys(r.values)))];
    return (
      <>
        {!rs.length ? (
          <p className="empty">Add the records you want to work with.</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {fields.map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rs.map((row) => (
                  <tr key={row.id}>
                    {fields.map((k) => (
                      <td key={k}>{display(row.values[k])}</td>
                    ))}
                    <td>
                      <button
                        className="link"
                        onClick={() => {
                          open("records");
                          setEdit(row.id);
                          setInput(JSON.stringify(row.values, null, 2));
                        }}
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }
  function activity() {
    return (
      <div className="jobs">
        {jobs.length === 0 && (
          <p className="empty">Your requests and approvals will appear here.</p>
        )}
        {jobs.map((j) => {
          const p =
            j.kind === "projection" &&
            data.capabilities.find((x) => x.hash === j.hash)?.program;
          return (
            <article className="job" key={j.id}>
              <div className="row">
                <strong>{j.intent}</strong>
                <small>
                  {j.status} · {seconds(j.created)}
                </small>
              </div>
              <p>{j.detail}</p>
              {j.status === "done" && (
                <button
                  onClick={() =>
                    doIt(async () => {
                      if (j.kind === "fit") {
                        setTab("Photos");
                        return;
                      }
                      const v = data.history.find((x) => x.task === j.id);
                      if (v && v.id !== data.view?.id)
                        await act("restore", { id: v.id });
                      setTab("Workspace");
                    })
                  }
                >
                  {j.kind === "fit" ? "Open photo" : "Open view"}
                </button>
              )}
              {j.status === "approval" && (
                <>
                  <p>
                    {p
                      ? describe(p)
                      : tools.find((t) => t.action === j.kind)?.summary}
                  </p>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      doIt(() => act("decide", { id: j.id, decision: "allow" }))
                    }
                  >
                    Approve once
                  </button>
                </>
              )}
              {[
                "requested",
                "designing",
                "approval",
                "queued",
                "running",
              ].includes(j.status) && (
                <button
                  onClick={() =>
                    doIt(() => act("decide", { id: j.id, decision: "cancel" }))
                  }
                >
                  Cancel
                </button>
              )}
            </article>
          );
        })}
      </div>
    );
  }
  function describe(p) {
    if (p.operator)
      return tools.find((t) => t.id === p.operator)?.summary || p.title;
    return [
      p.measure === "none"
        ? "Show " + p.columns.join(", ")
        : p.measure +
          " " +
          (p.numeric || "records") +
          (p.group ? " by " + p.group : ""),
      ...p.filters.map((f) => f.field + " = " + f.value),
      p.sort ? "sort " + p.sort + " " + p.direction : "",
      p.display + " view",
    ]
      .filter(Boolean)
      .join(" · ");
  }
  function gallery(v) {
    return (
      <div className="gallery">
        {v.rows
          .filter((r) => photos.includes(r.asset))
          .map((row, i) => {
            const owned = data.records.filter(
              (r) => r.values.asset === row.asset,
            );
            const record = owned.length === 1 ? owned[0] : null;
            return (
              <figure key={i}>
                <img src={media(row.asset)} alt={String(row.asset)} />
                <figcaption>
                  <strong>
                    {v.spec.columns
                      .filter(
                        (k) => k !== "asset" && typeof row[k] !== "boolean",
                      )
                      .map((k) => display(row[k]))
                      .join(" / ") || row.asset}
                  </strong>
                  {record && (
                    <div className="flags">
                      {Object.entries(record.values)
                        .filter(([, value]) => typeof value === "boolean")
                        .map(([field, value]) => (
                          <button
                            key={field}
                            aria-pressed={value}
                            disabled={busy}
                            onClick={() =>
                              doIt(() =>
                                act("edit", {
                                  id: record.id,
                                  revision: data.revision,
                                  values: { ...record.values, [field]: !value },
                                }),
                              )
                            }
                          >
                            {value ? "✓ " : ""}
                            {field}
                          </button>
                        ))}
                    </div>
                  )}
                </figcaption>
              </figure>
            );
          })}
      </div>
    );
  }
  function files() {
    return (
      <>
        <div className="row">
          <h2>Photos</h2>
          <label className="upload">
            Add photo
            <input
              type="file"
              accept="image/jpeg"
              onChange={(e) => {
                const file = e.target.files[0];
                if (!file) return;
                doIt(async () => {
                  if (file.size > 2000000)
                    throw Error("Use a JPEG under 2 MB.");
                  const raw = await new Promise((resolve, reject) => {
                    const fr = new FileReader();
                    fr.onload = () => resolve(fr.result.split(",")[1]);
                    fr.onerror = reject;
                    fr.readAsDataURL(file);
                  });
                  await act("photo", { label: file.name, data: raw });
                });
              }}
            />
          </label>
        </div>
        {assets.length > 0 && (
          <div className="gallery">
            {assets.map((a) => (
              <figure key={a.id}>
                <img src={media(a.id)} alt={a.label} />
                <figcaption>{a.label}</figcaption>
              </figure>
            ))}
          </div>
        )}
        {photos.length > 0 &&
          tools.filter(hasTool).map((tool) => (
            <form
              key={tool.id}
              className="fit"
              onSubmit={(e) => {
                e.preventDefault();
                const values = Object.fromEntries(
                  new FormData(e.currentTarget),
                );
                doIt(async () => {
                  await act(tool.action, values);
                  setTab("Activity");
                });
              }}
            >
              <h3>{tool.title}</h3>
              {tool.inputs.map((field) => (
                <label key={field.name}>
                  {field.label}
                  {field.kind === "photo" ? (
                    <select name={field.name}>
                      {photos.map((key) => (
                        <option key={key} value={key}>
                          {assets.find((a) => a.id === key)?.label || key}
                        </option>
                      ))}
                    </select>
                  ) : field.kind === "choice" ? (
                    <select name={field.name}>
                      {field.choices.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      name={field.name}
                      required
                      maxLength={field.maxLength}
                      defaultValue={field.default || ""}
                    />
                  )}
                </label>
              ))}
              <button>{tool.submit}</button>
            </form>
          ))}
      </>
    );
  }
  return (
    <>
      {appbar()}
      <div className="layout">
        <aside>
          <div className="nav-title">
            <span>Contexts</span>
            <button aria-label="New context" onClick={() => open("new")}>
              +
            </button>
          </div>
          {list.map((x) => (
            <button
              className={"nav " + (x.id === cid ? "current" : "")}
              key={x.id}
              onClick={() => go(x.id)}
            >
              {x.name}
              <small>
                {x.type === "crystallized" ? "Template" : "Context"}
              </small>
            </button>
          ))}
        </aside>
        <main>
          {error && (
            <div role="alert" className="error">
              {error}
              <button onClick={() => fail("")}>Dismiss</button>
            </div>
          )}
          {!cid ? (
            <>
              <div className="heading">
                <div>
                  <small>Workspace</small>
                  <h1>Your contexts</h1>
                </div>
                <button className="primary" onClick={() => open("new")}>
                  New context
                </button>
              </div>
              {list.length > 0 && (
                <div className="cards">
                  {list.map((x) => (
                    <button key={x.id} onClick={() => go(x.id)}>
                      <small>
                        {x.type === "crystallized" ? "Template" : "Context"}
                      </small>
                      <strong>{x.name}</strong>
                      <span>Open ↗</span>
                    </button>
                  ))}
                </div>
              )}
              {examples.map((example) => (
                <section className="example" key={example.id}>
                  <div>
                    <h2>{example.name}</h2>
                    <p>{example.description}</p>
                  </div>
                  <button
                    onClick={() => {
                      setSample(example);
                      open("sample");
                    }}
                  >
                    Load sample
                  </button>
                </section>
              ))}
            </>
          ) : !data ? (
            <p>Opening context…</p>
          ) : (
            <>
              <div className="heading">
                <div>
                  <small>
                    {isTemplate ? "Workflow template" : "Persistent context"}
                  </small>
                  <h1>{c.name}</h1>
                </div>
                {isTemplate ? (
                  <button
                    className="primary"
                    onClick={() => open("instantiate")}
                  >
                    Start new run
                  </button>
                ) : (
                  <button onClick={() => open("records")}>Add records</button>
                )}
              </div>
              {isTemplate ? (
                <>
                  <h2>Saved workflow</h2>
                  {data.capabilities.map((x) => (
                    <p key={x.hash}>{describe(x.program)}</p>
                  ))}
                </>
              ) : (
                <>
                  <nav>
                    {[
                      "Workspace",
                      "Records",
                      "Capabilities",
                      "Activity",
                      "Photos",
                    ].map((x) => (
                      <button
                        className={tab === x ? "selected" : ""}
                        key={x}
                        onClick={() => setTab(x)}
                      >
                        {x}
                        {x === "Records" ? " · " + data.records.length : ""}
                        {x === "Activity" &&
                        jobs.some((j) => j.status === "approval")
                          ? " •"
                          : ""}
                      </button>
                    ))}
                  </nav>
                  {tab === "Workspace" && (
                    <>
                      <form
                        className="composer"
                        onSubmit={(e) => {
                          e.preventDefault();
                          doIt(async () => {
                            await act("request", {
                              intent,
                              revision: data.revision,
                            });
                            setIntent("");
                            setTab("Activity");
                          });
                        }}
                      >
                        <label htmlFor="intent">
                          What would you like to do with these records?
                        </label>
                        <div>
                          <input
                            id="intent"
                            value={intent}
                            maxLength={700}
                            onChange={(e) => setIntent(e.target.value)}
                            placeholder="Describe a view or calculation"
                            required
                          />
                          <button
                            className="primary"
                            disabled={busy || !data.records.length}
                          >
                            Generate
                          </button>
                        </div>
                      </form>
                      {data.view ? (
                        <section>
                          <div className="row">
                            <h2>{data.view.spec.title}</h2>
                            <button onClick={() => open("template")}>
                              Save as template
                            </button>
                          </div>
                          {data.view.spec.display === "gallery" &&
                            gallery(data.view)}
                          <SairiUIRenderer
                            document={c.uiSpecification}
                            host={{ context: c, permissions: {} }}
                          />
                          <small className="proof">
                            {data.view.proof.backend} ·{" "}
                            {data.view.proof.destroyed
                              ? "worker destroyed · "
                              : ""}
                            saved view
                          </small>
                        </section>
                      ) : (
                        recordTable()
                      )}
                    </>
                  )}
                  {tab === "Records" && recordTable()}
                  {tab === "Activity" && activity()}
                  {tab === "Photos" && files()}
                  {tab === "Capabilities" && (
                    <>
                      <h2>Saved capabilities</h2>
                      {tools
                        .filter((t) => !hasTool(t))
                        .map((t) => (
                          <article className="job" key={t.id}>
                            <div className="row">
                              <strong>{t.title}</strong>
                              <button
                                onClick={() =>
                                  doIt(() => act("enabletool", { id: t.id }))
                                }
                              >
                                Add to context
                              </button>
                            </div>
                            <p>{t.summary}</p>
                          </article>
                        ))}
                      {data.capabilities.length === 0 && (
                        <p className="empty">
                          Generate a view to add its capability here.
                        </p>
                      )}
                      {data.capabilities.map((x) => (
                        <article key={x.hash} className="job">
                          <div className="row">
                            <strong>{x.program.title}</strong>
                            {x.program.operator ? (
                              <button onClick={() => setTab("Photos")}>
                                Choose photos
                              </button>
                            ) : (
                              <button
                                onClick={() =>
                                  doIt(async () => {
                                    await act("reuse", { hash: x.hash });
                                    setTab("Activity");
                                  })
                                }
                              >
                                Run again
                              </button>
                            )}
                          </div>
                          <p>{describe(x.program)}</p>
                          <code>{x.hash}</code>
                        </article>
                      ))}
                      {data.history.length > 1 && (
                        <>
                          <h2>View history</h2>
                          {data.history.map((v, i) => (
                            <button
                              key={v.id}
                              onClick={() =>
                                doIt(async () => {
                                  await act("restore", { id: v.id });
                                  setTab("Workspace");
                                })
                              }
                            >
                              Restore view {data.history.length - i}
                            </button>
                          ))}
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </main>
      </div>
      {dialog && (
        <div className="shade">
          <form className="dialog" onSubmit={submitDialog}>
            <h2>
              {
                {
                  new: "New context",
                  sample: "Load sample context",
                  records: edit === null ? "Add records" : "Edit record",
                  template: "Save workflow template",
                  instantiate: "Start a new run",
                }[dialog]
              }
            </h2>
            {dialog === "records" ? (
              <label>
                Record or array of records (JSON)
                <textarea
                  autoFocus
                  required
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={'[{"team":"Design","hours":4}]'}
                />
              </label>
            ) : (
              <label>
                Name
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required={dialog !== "sample"}
                  maxLength={120}
                  placeholder={dialog === "sample" ? sample.name : ""}
                />
              </label>
            )}
            {dialog === "instantiate" &&
              c.template.inputs.map((i) => (
                <label key={i.name}>
                  Filter {i.label} equals
                  <input name={i.name} required maxLength={120} />
                </label>
              ))}
            {dialog === "template" && (
              <p>
                Only the transform and field names carry over. The new context
                starts with empty records and fresh approvals.
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="actions">
              <button type="button" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button disabled={busy} className="primary">
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
const params = new URLSearchParams(location.search);
const cid = params.get("context"), hash = params.get("app");
createRoot(document.getElementById("root")).render(cid && hash ? <ContextApp api={api} cid={cid} hash={hash}/> : <App />);
