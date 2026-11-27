import {noteView,newNote} from "/notes.js";
import {fittingForm,fittingList,inspectFit} from "/fittings.js";
const $ = (id) => document.getElementById(id);
const jackets = {olive:"Olive twill",oat:"Oat linen",navy:"Midnight wool"};
const shoes = {black:"Black leather",brown:"Cognac leather"};
const first = "Show me how each of my three jackets would look for this wedding.";
const pairs = "Keep my pinned jackets and compare each with black and brown shoes.";
let current, contexts = [], poll, submitting = false, lastRun = null;
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(path, body) {
  const res = await fetch(path, body ? {method:"POST",headers:{"Content-Type":"application/json","X-Context-OS":"1"},body:JSON.stringify(body)} : {});
  const data = await res.json();
  if(!res.ok) throw new Error(data.error || "Request failed");
  return data;
}
function message(text, busy=false) {
  $("notice").className = busy ? "busy" : "";
  $("notice").textContent = text;
}
function materials() {
  return '<div class="material-grid"><article class="material"><div class="invitation"><small>You are invited</small><strong class="inv-title">Garden wedding</strong><span>Sonoma · Four in the afternoon</span></div><div class="caption"><strong>The invitation</strong><small>Outdoor ceremony · Cocktail attire</small></div></article><article class="material"><div class="pic portrait"><img src="/media/olive-black.webp" alt="The sample wardrobe model"></div><div class="caption"><strong>Portrait</strong><small>Sample photo</small></div></article><article class="material"><div class="pic jackets">'+Object.keys(jackets).map(j=>'<span><img src="/media/'+j+'-black.webp" alt="'+jackets[j]+' jacket"></span>').join("")+'</div><div class="caption"><strong>Wardrobe</strong><small>Three jackets · Two pairs of shoes</small></div></article></div>';
}
function pinButton(r) {
  const pinned=current.pins.includes(r.jacket);
  return '<button data-op="pin" data-value="'+r.jacket+'" aria-label="'+(pinned?'Unpin ':'Pin ')+jackets[r.jacket]+'" aria-pressed="'+pinned+'" class="'+(pinned?'on':'')+'">'+(pinned?'✓ Pinned':'+ Pin')+'</button>';
}
function favorite(r, full=false) {
  const on=current.favorite===r.id;
  return '<button class="favorite '+(on?'on':'')+'" aria-pressed="'+on+'" aria-label="'+(on?'Clear favorite ':'Favorite ')+jackets[r.jacket]+' with '+shoes[r.shoe]+'" data-op="favorite" data-value="'+r.id+'">'+(on?'♥':'♡')+(full?(on?' Favorite':' Save look'):'')+'</button>';
}
function card(r, matrix) {
  return '<article class="look" data-look="'+r.id+'"><div class="look-image"><img src="'+r.src+'" alt="'+jackets[r.jacket]+' jacket with '+shoes[r.shoe]+' shoes">'+pinButton(r)+'</div><div class="look-foot"><div><div class="card-title">'+jackets[r.jacket]+'</div><div class="look-meta">'+shoes[r.shoe]+' shoes</div></div>'+favorite(r,matrix)+'</div></article>';
}
function pairedRows(rows){
  const visible=[...new Set(rows.map(r=>r.jacket))];
  return '<div class="pair-board">'+visible.map(j=>{
    const group=rows.filter(r=>r.jacket===j);
    return '<section class="pair-group"><div class="pair-heading"><h3>'+jackets[j]+'</h3>'+pinButton(group[0])+'</div><div class="pair-pics">'+group.map(r=>'<article class="pair-look" data-look="'+r.id+'"><button class="zoom" aria-label="Enlarge '+jackets[j]+' with '+shoes[r.shoe]+'" data-zoom="'+r.id+'"><img src="'+r.src+'" alt="'+jackets[j]+' with '+shoes[r.shoe]+' shoes"></button><div class="pair-foot"><span>'+shoes[r.shoe]+'</span>'+favorite(r)+'</div></article>').join("")+'</div></section>';
  }).join("")+'</div>';
}
function render() {
  for(const id of ["materials","history","fit-open","add"])$(id).disabled=false;
  const c=current, view=c.view, busy=submitting||c.runs.some(r=>r.status==="running");
  $("crumb").textContent=c.title; $("title").textContent=c.title; document.title=c.title+" · Context OS";
  $("subtitle").textContent="An afternoon garden ceremony in Sonoma. Cocktail attire.";
  $("contexts").innerHTML=contexts.map(x=>'<a href="#'+x.id+'" class="'+(x.id===c.id?'active':'')+'">'+esc(x.title)+'</a>').join("");
  let html, hints;
  $("fit-open").hidden=c.kind==="blank";$("materials").hidden=c.kind==="blank";
  if(c.kind==="blank"){
    $("subtitle").textContent="Notes and decisions in this context.";
    html=noteView(c,esc);hints=c.notes.length?[["Make a table","Show these notes as a table, sorted alphabetically."],["Make a board","Arrange these notes as cards, newest first."]]:[];
  } else if(!view){
    html='<div class="board-head"><h2>Source materials</h2><span class="count">Sample wardrobe</span></div>'+materials();
    hints=[["Try on the jackets",first],["Compare the shoes","Compare all jackets with both black and brown shoes in a matrix."]];
  } else {
    const rows=view.items.map(id=>c.records.find(r=>r.id===id)).filter(Boolean), spec=view.spec, matrix=spec.layout==="matrix";
    const heading=spec.layout==="table"?"Comparison table":matrix?"Jackets × shoes":"Jacket comparison";
    html='<div class="board-head"><h2>'+heading+'</h2><div class="right"><span class="count">'+rows.length+' looks · '+c.pins.length+' pinned</span><button class="quiet" data-op="undo">Undo view</button></div></div>';
    if(spec.layout==="table"){
      html+='<div class="table-wrap"><table><thead><tr><th>Jacket</th><th>Shoes</th><th>Shortlist</th><th>Favorite</th></tr></thead><tbody>'+rows.map(r=>'<tr data-look="'+r.id+'"><td><img src="'+r.src+'" alt="">'+jackets[r.jacket]+'</td><td>'+shoes[r.shoe]+'</td><td>'+pinButton(r)+'</td><td>'+favorite(r)+'</td></tr>').join("")+'</tbody></table></div>';
    } else if(matrix) html+=pairedRows(rows);
    else html+='<div class="'+(matrix?'matrix':'gallery')+'">'+rows.map(r=>card(r,matrix)).join("")+'</div>';
    hints=c.pins.length ? [["Compare shoes for my pins",pairs],["Show as a table","Keep the same selection and show it as a table."],["All three jackets",first]] : [["Compare both shoe colors","Show all jackets with both black and brown shoes in a comparison matrix."],["Show as a table","Keep the same selection and show it as a table."]];
  }
  $("content").innerHTML=html;
  $("fittings").innerHTML=fittingList(c,esc);
  if(c.fittings?.some(f=>f.status==="running")&&!busy)schedule(4500);
  $("suggestions").innerHTML=hints.map(([label,text])=>'<button data-intent="'+esc(text)+'">'+esc(label)+'</button>').join("");
  $("submit").disabled=busy;
  document.querySelectorAll("[data-op],[data-intent]").forEach(b=>b.disabled=busy);
  if(c.runs.some(r=>r.status==="running")){message("Planning the view and starting an isolated worker…",true); schedule();}
  else if(c.runs[0]?.status==="failed"&&lastRun===c.runs[0].id) message(c.runs[0].detail.error);
  else if(c.runs[0]?.status==="completed"&&lastRun===c.runs[0].id){message("View saved. Worker released.");lastRun=null;}
}
function schedule(delay=800){
  clearTimeout(poll); const id=current.id;
  poll=setTimeout(async()=>{try {const next=await api("/api/contexts/"+id);if(current.id===id&&next.revision>=current.revision){current=next;render();}}catch(e){message(e.message);schedule();}},delay);
}
async function select(){
  clearTimeout(poll); const id=location.hash.slice(1);
  if(!contexts.some(c=>c.id===id)){const desk=await api("/api/desktop");if(contexts[0])location.replace("#"+(contexts.some(c=>c.id===desk.active)?desk.active:contexts[0].id));return;}
  const c=await api("/api/contexts/"+id);if(location.hash.slice(1)!==id)return;
  current=c; await api("/api/focus",{id:c.id}); lastRun=c.runs.find(r=>r.status==="running")?.id??null;message("");$("request").value="";render();
}
async function change(op,value=null){
  if(submitting||!current)return;
  const id=current.id,revision=current.revision;
  submitting=true;message("");render();
  try{
    const c=await api("/api/contexts/"+id+"/actions",{action:op,value,revision});
    if(current.id===id){current=c;if(op==="intent"){lastRun=c.runs[0].id;$("request").value="";}else message("Saved to this context.");}
  } catch(e){
    if(current.id===id){message(e.message);current=await api("/api/contexts/"+id);}
  } finally {submitting=false;render();}
}
async function refresh(cid){const c=await api("/api/contexts/"+cid);if(current.id===cid){current=c;render();}}
$("fit-open").onclick=()=>fittingForm({panel,api,context:current,refresh,escape:esc});
$("fittings").onclick=async e=>{
  const show=e.target.closest("[data-fit-id]"), retry=e.target.closest("[data-fit-retry]");
  if(show)inspectFit(current,show.dataset.fitId,panel,esc);
  if(retry)try{await api("/api/contexts/"+current.id+"/fittings",{retry:retry.dataset.fitRetry});await refresh(current.id);}catch(err){message(err.message);}
};
function panel(name,content){
  $("panel-name").textContent=name;$("panel-body").innerHTML=content;
  if(!$("panel").open)$("panel").showModal();
}
$("content").addEventListener("click",e=>{if(e.target.closest("#add-note"))newNote(panel,change);const b=e.target.closest("[data-op]");if(b)change(b.dataset.op,b.dataset.value);
  const z=e.target.closest("[data-zoom]");
  if(z){const r=current.records.find(x=>x.id===z.dataset.zoom);if(r)panel(jackets[r.jacket]+" · "+shoes[r.shoe],'<img class="zoomed" alt="Full outfit" src="'+r.src+'">');}});
$("suggestions").addEventListener("click",e=>{const b=e.target.closest("[data-intent]");if(b)change("intent",b.dataset.intent);});
$("intent").onsubmit=e=>{e.preventDefault();const v=$("request").value.trim();if(v)change("intent",v);};
$("request").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();$("intent").requestSubmit();}};
$("close-panel").onclick=()=>$("panel").close();
$("panel").onclick=e=>{if(e.target===$("panel"))$("panel").close();};
$("materials").onclick=()=>panel("Source materials",'<h3>Invitation</h3><p>Garden wedding in Sonoma. Four in the afternoon. Cocktail attire.</p><h3>Sample wardrobe</h3><p>One fictional model, olive twill, oat linen and midnight wool jackets, and black and cognac leather shoes.</p><h3>Image provenance</h3><p>Six synthetic try-on photographs were prepared for this demo. The comparison opens these saved images. Photo fitting renders a new garment substitution from a person photo and a garment photo inside this VM.</p>');
$("history").onclick=()=>panel("Activity",current.runs.map(r=>'<div class="run"><strong>'+esc(r.status)+'</strong><p>'+esc(r.prompt)+'</p><small>'+(r.status==="completed"?esc(r.detail.model)+' · VM worker '+esc(r.detail.worker)+' · released in '+(r.detail.workerMs/1000).toFixed(1)+'s':esc(r.detail.error||"In progress"))+'</small></div>').join("")+'<h3>Context history</h3><ol>'+current.events.map(x=>'<li>'+esc(x.label)+'</li>').join("")+'</ol>');
$("add").onclick=()=>{
  panel("New context",'<form class="new-form" id="new-form"><label for="new-title">Name</label><input id="new-title" maxlength="64" placeholder="Wedding rehearsal" required><label>Start with<select id="context-kind"><option value="blank">Blank context</option><option value="wardrobe">Sample wedding wardrobe</option></select></label><button class="primary">Create context</button></form>');
  $("new-form").onsubmit=async e=>{e.preventDefault();try{const c=await api("/api/contexts",{title:$("new-title").value,kind:$("context-kind").value});contexts=await api("/api/contexts");$("panel").close();location.hash=c.id;}catch(err){message(err.message);}};
};
window.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"&&!$("panel").open){e.preventDefault();$("request").focus();}});
window.addEventListener("hashchange",()=>select().catch(e=>message(e.message)));
(async()=>{contexts=await api("/api/contexts");await select();})().catch(e=>message(e.message));

