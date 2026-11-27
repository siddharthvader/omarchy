export function noteView(c,esc){
  const view=c.view, byId=new Map(c.notes.map(n=>[n.id,n]));
  const order=view?[...view.items,...c.notes.map(n=>n.id).filter(id=>!view.items.includes(id))]:c.notes.map(n=>n.id);
  const notes=order.map(id=>byId.get(id)).filter(Boolean),layout=view?.spec.layout||"list";
  const head='<div class="board-head"><h2>'+esc(view?.spec.heading||"Records")+'</h2><div class="right">'+(view?'<button class="quiet" data-op="undo">Undo view</button>':'')+'<button class="quiet" id="add-note">Add note</button></div></div>';
  if(!notes.length)return head+'<div class="blank-note">Add your first note, then ask for a table, a list, or a board.</div>';
  if(layout==="table")return head+'<table><thead><tr><th>Title</th><th>Note</th></tr></thead><tbody>'+notes.map(n=>'<tr><td>'+esc(n.title)+'</td><td>'+esc(n.body)+'</td></tr>').join("")+'</tbody></table>';
  return head+'<div class="notes '+layout+'">'+notes.map(n=>'<article><strong>'+esc(n.title)+'</strong><p>'+esc(n.body)+'</p></article>').join("")+'</div>';
}
export function newNote(panel,change){
  panel("Add note",'<form class="new-form" id="note-form"><label>Title<input name="title" maxlength="100" required></label><label>Note<textarea name="body" maxlength="2200" rows="4" required></textarea></label><button class="primary">Save note</button></form>');
  document.getElementById("note-form").onsubmit=async e=>{e.preventDefault();const row=Object.fromEntries(new FormData(e.currentTarget));document.getElementById("panel").close();await change("note",row);};
}

