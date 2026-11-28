import React, {useEffect, useRef, useState} from "react";
import {SairiUIRenderer} from "sairi-renderer";

export function ContextApp({api, cid, hash}) {
  const [data,setData] = useState(null);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [intent,setIntent] = useState("");
  const sequence = useRef(0);
  const applied = useRef(0);
  const route = "contexts/"+cid;
  async function refresh() {
    const stamp=++sequence.current;
    const next=await api(route+"/apps/"+hash);
    if(stamp>applied.current) { applied.current=stamp; setData(next); }
  }
  useEffect(()=>{
    refresh().catch(e=>setError(e.message));
    const source=new EventSource("/api/events");
    source.onmessage=()=>refresh().catch(e=>setError(e.message));
    return ()=>source.close();
  },[cid,hash]);
  useEffect(()=>{
    if(data)document.title=data.app.program.title+" · "+data.context.name;
  },[data?.app.program.title,data?.context.name]);
  async function act(op,body) {
    if(busy)return;
    setBusy(true);setError("");
    try { await api(route+"/"+op,body);await refresh(); }
    catch(e) {setError(e.message);}
    finally {setBusy(false);}
  }
  if(!data)return <main className="standalone"><p>{error||"Opening app…"}</p></main>;
  const tool=data.app.kind==="fit";
  const current=data.view;
  const photos=[...new Set([...data.records.map(r=>r.values.asset).filter(Boolean),...data.artifacts.map(a=>a.alias||a.id)])];
  const media=id=>"/api/"+route+"/media/"+encodeURIComponent(id);
  const tasks=data.tasks.filter(t=>t.kind===(tool?"fit":"projection"));
  const pending=tasks.filter(t=>["requested","designing","approval","queued","running"].includes(t.status));
  const completed=data.artifacts.filter(a=>!a.alias);
  return <main className="standalone">
    <header className="app-heading">
      <div><span className="context-name">{data.context.name}</span><h1>{data.app.program.title}</h1></div>
      <span className="saved-state">Saved in context</span>
    </header>
    {error&&<p role="alert">{error}</p>}
    {pending.map(t=><section className="app-task" key={t.id}>
      <strong>{t.intent}</strong><p>{t.status==="approval"?"Review this request before the worker runs.":t.status==="running"?"Working in a disposable environment…":"Preparing your app…"}</p>
      {t.status==="approval"&&<button className="primary" disabled={busy} onClick={()=>act("decide",{id:t.id,decision:"allow"})}>Approve</button>}
      <button disabled={busy} onClick={()=>act("decide",{id:t.id,decision:"cancel"})}>Cancel</button>
    </section>)}
    {tool ? <>
      <form className="native-fit" onSubmit={e=>{e.preventDefault();act("fit",Object.fromEntries(new FormData(e.currentTarget)));}}>
        <div className="photo-pickers">
          {[["person","Person photo"],["garment","Garment photo"]].map(([key,name])=><label key={key}>{name}
            <select name={key} defaultValue={photos[0]} onChange={e=>{const el=e.currentTarget.parentElement.querySelector("img");el.src=media(e.target.value);}}>
              {photos.map(id=><option key={id} value={id}>{data.artifacts.find(a=>a.id===id)?.label||id}</option>)}
            </select>
            {photos[0]&&<img src={media(photos[0])} alt={name}/>}
          </label>)}
        </div>
        <div className="fit-options"><label>Garment photo type<select name="photoType"><option value="model">On a person</option><option value="flat-lay">Flat lay</option></select></label>
        <label>Result name<input name="label" defaultValue="New fitting" maxLength={80} required/></label></div>
        <button className="primary" disabled={busy||pending.length>0}>Try on this garment</button>
      </form>
      {completed.length>0&&<section><h2>Saved results</h2><div className="app-gallery">{completed.map(a=><figure key={a.id}><img src={media(a.id)} alt={a.label}/><figcaption>{a.label}</figcaption></figure>)}</div></section>}
    </> : <>
      {current?.spec.display==="gallery" ? <div className="app-gallery">{current.rows.map((row,index)=>{
        const record=data.records.find(r=>r.values.asset===row.asset);
        return <figure key={row.asset||index}>
          <img src={media(row.asset)} alt={row.asset}/>
          <figcaption><strong>{[row.jacket,row.shoes].filter(Boolean).join(" / ")||row.asset}</strong>
            {record&&Object.entries(record.values).filter(([,v])=>typeof v==="boolean").map(([field,value])=><button key={field} className={value?"chosen":""} aria-pressed={value} disabled={busy} onClick={()=>act("edit",{id:record.id,revision:data.revision,values:{...record.values,[field]:!value}})}>{value?"✓ ":""}{field}</button>)}
          </figcaption>
        </figure>;
      })}</div> : current ? <SairiUIRenderer document={data.uiSpecification} host={{context:data.context,permissions:{}}}/> : <p>Run this app to create its first result.</p>}
      <form className="app-intent" onSubmit={e=>{e.preventDefault();act("request",{intent,revision:data.revision});setIntent("");}}>
        <label htmlFor="app-intent">Create another app from this context</label>
        <div><input id="app-intent" value={intent} onChange={e=>setIntent(e.target.value)} placeholder="Show just my pinned choices…" required/><button className="primary" disabled={busy||!intent}>Create app</button></div>
      </form>
      <button disabled={busy||pending.length>0} onClick={()=>act("reuse",{hash})}>Run again with current records</button>
    </>}
    <footer className="app-footer">Context OS · {tool?"Local image model":current?.proof.destroyed?"Computation complete · worker closed":"Saved capability"}</footer>
  </main>;
}
